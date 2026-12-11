async page => {
  const main = 'http://127.0.0.1:20420';
  const office = 'http://127.0.0.1:20404';
  const mailbox = 'http://127.0.0.1:20425';
  const nonce = Date.now().toString(36);
  const subject = `Release QA ${nonce}`;
  const password = 'release-member-test-12345';
  const browser = page.context().browser();
  const adminContext = await browser.newContext({ viewport: { width: 1366, height: 850 } });
  const memberContext = await browser.newContext({ viewport: { width: 340, height: 660 }, reducedMotion: 'reduce' });
  const admin = await adminContext.newPage();
  const member = await memberContext.newPage();
  const errors = [];
  for (const screen of [page, admin, member]) {
    screen.setDefaultTimeout(14000);
    screen.on('pageerror', error => errors.push(error.message));
  }
  const assert = (condition, message) => { if (!condition) throw Error(message); };
  const ready = async (screen, origin) => {
    const response = await screen.request.get(origin + '/api/health/ready');
    assert(response.status() === 200 && (await response.json()).ok === true, 'Fixture not ready: ' + origin);
  };
  const settleNotice = async (screen, message) => {
    const dialog = screen.getByRole('alertdialog');
    await dialog.getByText(message, {exact:true}).waitFor();
    await dialog.getByRole('button', {name:'ตกลง', exact:true}).click();
  };
  async function register(screen, role) {
    const email = `qa-${role}-${nonce}@example.test`;
    await screen.goto(main + '/register');
    await screen.getByRole('textbox',{name:'ชื่อที่แสดง',exact:true}).fill(`Release QA ${role}`);
    await screen.getByRole('textbox',{name:'อีเมล',exact:true}).fill(email);
    await screen.getByRole('textbox',{name:'ชื่อผู้ใช้',exact:true}).fill(`qa${role}${nonce}`);
    await screen.getByRole('textbox',{name:'รหัสผ่าน',exact:true}).fill(password);
    await screen.getByRole('textbox',{name:'ยืนยันรหัสผ่าน',exact:true}).fill(password);
    await screen.getByRole('button',{name:'สมัครสมาชิก',exact:true}).click();
    await screen.getByRole('heading',{name:'ยืนยันอีเมล',exact:true}).waitFor();
    const delivered = await screen.request.get(`${mailbox}/code?recipient=${encodeURIComponent(email)}`);
    assert(delivered.status() === 200, 'Verification message was not received over SMTP');
    const code = (await delivered.json()).code;
    const codeField = screen.getByRole('textbox',{name:'รหัสยืนยัน',exact:true});
    const codeLength = Number(await codeField.getAttribute('maxlength'));
    assert(/^\d+$/.test(code) && code.length === codeLength, 'Unexpected signup code format');
    await codeField.fill(code);
    const verified = screen.waitForResponse(response=>response.url()===main+'/api/email/verify' && response.request().method()==='POST');
    await screen.getByRole('button',{name:'ยืนยันอีเมล',exact:true}).click();
    assert((await verified).ok(), 'Signup verification failed');
    await screen.waitForURL(/\/workspace(?:\/|$)/);
    const session = await screen.request.get(main+'/api/state?view=summary');
    assert(session.ok() && (await session.json()).user.emailVerified === true, 'Session has no verified email');
  }

  try {
    await Promise.all([ready(page, main), ready(admin, office)]);
    await page.context().clearCookies();
    await page.setViewportSize({width:1366,height:850});
    await admin.goto(office);
    await admin.getByRole('textbox',{name:'อีเมล',exact:true}).fill('release-admin@example.test');
    await admin.getByRole('textbox',{name:'รหัสผ่าน',exact:true}).fill('release-office-test-12345');
    await admin.getByRole('button',{name:'เข้าสู่ระบบ',exact:true}).click();
    const feedbackPage = admin.getByRole('link',{name:'ข้อเสนอแนะ',exact:true});
    const feedbackPanel = admin.getByRole('region',{name:'ข้อเสนอแนะจากผู้ใช้'});
    const inbox = url => url.origin === office && url.pathname === '/api/admin/feedback';
    let failFirst;
    const firstHeld = new Promise(resolve=>{failFirst=resolve;});
    await admin.route(inbox,async route=>{
      await firstHeld;
      await route.fulfill({status:503,json:{error:'Release QA temporary load failure'}});
    },{times:1});
    await feedbackPage.click();
    const placeholder = feedbackPanel.locator('.feedbackSkeleton li').first();
    await placeholder.waitFor({state:'visible'});
    const skeletonHeight = await placeholder.evaluate(element=>element.getBoundingClientRect().height);
    assert(await feedbackPanel.locator('.feedbackSkeleton').getAttribute('aria-hidden') === 'true', 'Skeleton exposed to assistive technology');
    failFirst();
    const failure = admin.getByRole('dialog',{name:'เกิดข้อผิดพลาด',exact:true});
    await failure.getByText('Release QA temporary load failure',{exact:true}).waitFor();
    assert(!(await feedbackPanel.getByText('ยังไม่มีข้อเสนอแนะ',{exact:true}).isVisible()), 'Load failure appeared as an empty inbox');
    await failure.getByRole('button',{name:'ลองอีกครั้ง',exact:true}).click();
    await feedbackPanel.getByText('ยังไม่มีข้อเสนอแนะ',{exact:true}).waitFor();

    await register(page, 'owner');
    const teamName = `Release QA Team ${nonce}`;
    const teamReply = await page.request.post(main+'/api/workspaces',{headers:{Origin:main},data:{name:teamName,type:'group'}});
    assert(teamReply.status() === 201, 'Could not create isolated team');
    const team = (await teamReply.json()).id;
    const invite = await page.request.post(`${main}/api/workspaces/${team}/invites`,{headers:{Origin:main},data:{}});
    assert(invite.ok(), 'Could not issue a fixture invitation');
    const code = (await invite.json()).token;

    await register(member, 'member');
    await member.getByRole('button',{name:'เลือกพื้นที่ทำงาน',exact:true}).click();
    await member.getByRole('button',{name:'ใช้รหัสเชิญ',exact:true}).click();
    const join = member.getByRole('dialog',{name:'ใช้รหัสเชิญ',exact:true});
    await join.getByRole('textbox',{name:'รหัสเชิญ',exact:true}).fill(code);
    await join.getByRole('button',{name:'เข้าร่วม',exact:true}).press('Enter');
    await join.waitFor({state:'hidden'});
    await member.goto(main+'/workspace/mine');
    await member.getByRole('button',{name:'สร้างโปรเจกต์',exact:true}).click();
    const projectForm = member.getByRole('dialog',{name:'สร้างโปรเจกต์',exact:true});
    await projectForm.getByRole('combobox',{name:'สร้างโปรเจกต์ไว้ที่'}).selectOption({label:teamName});
    await projectForm.getByText(/สร้างได้อีก 3/).waitFor();
    const projectName = `Release QA Project ${nonce}`;
    await projectForm.getByRole('textbox',{name:'ชื่อโปรเจกต์',exact:true}).fill(projectName);
    await projectForm.getByRole('textbox',{name:'คำอธิบายโปรเจกต์',exact:true}).fill('ทดสอบจากอิมเมจ Linux');
    const created = member.waitForResponse(response=>response.url()===main+'/api/projects' && response.request().method()==='POST');
    await projectForm.getByRole('button',{name:'สร้างโปรเจกต์',exact:true}).click();
    const createdReply = await created;
    assert(createdReply.status() === 201 && createdReply.request().postDataJSON().workspaceId === team, 'Project was not added to the selected team');
    const projectId = (await createdReply.json()).id;
    const heading = member.getByRole('heading',{name:projectName,exact:true});
    await heading.waitFor();

    await member.getByRole('button',{name:'สร้างงาน',exact:true}).click();
    const taskForm = member.getByRole('dialog',{name:'สร้างงาน',exact:true});
    const parentTitle = `Release QA Parent ${nonce}`;
    const taskSubmit = taskForm.getByRole('button',{name:'สร้างงาน',exact:true});
    await taskForm.getByRole('textbox',{name:/ชื่องาน/}).fill(parentTitle);
    const parentWrite = member.waitForResponse(response=>response.url()===main+'/api/tasks' && response.request().method()==='POST');
    await taskSubmit.click();
    const parentReply = await parentWrite;
    assert(parentReply.status() === 201, 'Could not save top-level task');
    const parentId = (await parentReply.json()).id;
    await settleNotice(member,'สร้างงานแล้ว');
    const parent = member.getByRole('dialog',{name:parentTitle,exact:true});
    await parent.getByRole('button',{name:'เพิ่มงานย่อย',exact:true}).click();
    const child = member.getByRole('dialog',{name:'สร้างงานย่อย',exact:true});
    const childTitle = `Release QA Child ${nonce}`;
    await child.getByRole('textbox',{name:/ชื่องาน/}).fill(childTitle);
    const childWrite = member.waitForResponse(response=>response.url()===main+'/api/tasks' && response.request().method()==='POST');
    await child.getByRole('button',{name:'สร้างงานย่อย',exact:true}).click();
    const childReply = await childWrite;
    assert(childReply.status() === 201, 'Could not save subtask');
    const childId = (await childReply.json()).id;
    await settleNotice(member,'สร้างงานย่อยแล้ว');
    await parent.getByRole('button',{name:new RegExp(childTitle)}).waitFor();
    const savedProject = await member.request.get(`${main}/api/state?view=summary&projectId=${projectId}`);
    assert(savedProject.ok() && (await savedProject.json()).tasks.some(task=>task.id === childId && task.parentId === parentId),
      'Subtask was not saved under the parent');
    await parent.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();

    await member.getByRole('button',{name:'ส่งข้อเสนอแนะ',exact:true}).click();
    const feedbackForm = member.getByRole('dialog',{name:'ส่งข้อเสนอแนะ',exact:true});
    await feedbackForm.getByRole('button',{name:'หมวดข้อเสนอแนะ',exact:true}).click();
    await feedbackForm.getByRole('option',{name:'บั๊ก',exact:true}).click();
    await feedbackForm.getByRole('textbox',{name:'หัวข้อ',exact:true}).fill(subject);
    await feedbackForm.getByRole('textbox',{name:'รายละเอียด',exact:true}).fill('ข้อเสนอแนะทดสอบจากอิมเมจที่จะปล่อย');
    await feedbackForm.getByRole('button',{name:'ส่งข้อเสนอแนะ',exact:true}).click();
    const receipt = member.getByRole('dialog',{name:'ส่งข้อเสนอแนะแล้ว',exact:true});
    const reference = await receipt.getByRole('textbox',{name:'เลขอ้างอิง',exact:true}).inputValue();
    assert(reference.length > 0, 'Missing member feedback receipt');
    assert((await member.request.get(office+'/api/admin/feedback?page=1')).status() === 401, 'Member could read Office feedback');

    const refresh = admin.getByRole('button',{name:'รีเฟรช',exact:true});
    await refresh.click();
    const item = feedbackPanel.locator('summary').filter({hasText:subject});
    await item.waitFor();
    const rowHeight = (await item.boundingBox()).height;
    assert(Math.abs(rowHeight - skeletonHeight) <= 15, 'Feedback skeleton height does not approximate a loaded row');
    await item.click();
    await feedbackPanel.getByText(reference,{exact:true}).waitFor();
    await admin.setViewportSize({width:340,height:660});
    let releaseRefresh;
    const heldRefresh = new Promise(resolve=>{releaseRefresh=resolve;});
    await admin.route(inbox,async route=>{await heldRefresh; await route.continue();},{times:1});
    await refresh.click();
    await feedbackPanel.getByText('กำลังโหลดข้อเสนอแนะล่าสุด…',{exact:true}).waitFor();
    assert(await feedbackPanel.getByText(reference,{exact:true}).isVisible(), 'Loaded feedback disappeared during refresh');
    releaseRefresh();
    await feedbackPanel.getByText('กำลังโหลดข้อเสนอแนะล่าสุด…',{exact:true}).waitFor({state:'hidden'});
    await feedbackPanel.getByText(reference,{exact:true}).waitFor();
    assert(await feedbackPanel.evaluate(element=>element.scrollWidth<=element.clientWidth+1), 'Office feedback overflowed mobile viewport');
    await page.goto(main+'/workspace/projects/'+projectId);
    await page.getByRole('heading',{name:projectName,exact:true}).waitFor();
    assert(!errors.length,errors.join('\n'));
    return {smtpVerifiedAccounts:2,joinedTeam:true,createdProject:true,subtaskSaved:true,officeMatchedReceipt:true,memberDenied:401,
      skeletonHeight,rowHeight,emptyAndErrorDistinct:true,retainedDuringRefresh:true,viewports:[1366,340],pageErrors:errors.length};
  } finally {
    await memberContext.close();
    await adminContext.close();
  }
}
