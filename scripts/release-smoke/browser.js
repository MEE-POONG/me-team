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
  const advisorContext = await browser.newContext({ viewport: { width: 340, height: 660 }, reducedMotion: 'reduce' });
  const admin = await adminContext.newPage();
  const member = await memberContext.newPage();
  const advisor = await advisorContext.newPage();
  const errors = [];
  for (const screen of [page, admin, member, advisor]) {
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
  async function openTask(screen, projectId, taskId, title) {
    await screen.goto(`${main}/workspace/projects/${projectId}?task=${taskId}`);
    const dialog = screen.locator('.td-dialog[open]');
    await dialog.getByRole('heading',{name:title,exact:true}).waitFor();
    return dialog;
  }
  async function verifyBoardNavigation(projectId, projectName, parentId, parentTitle, childId, childTitle) {
    const projectHeading = member.getByRole('main').getByRole('heading',{name:projectName,exact:true});
    const boardHeading = member.getByRole('main').getByRole('heading',{name:parentTitle,exact:true});
    const boardButton = member.locator(`button[data-action="open"][data-id="${parentId}"]`);
    await boardButton.press('Enter');
    await boardHeading.waitFor();
    const boardUrl = member.url();
    const params = () => new URL(member.url()).searchParams;
    assert(params().get('board') === parentId, 'Opening a board did not update the URL');
    await member.goBack();
    await projectHeading.waitFor();
    assert(await boardButton.evaluate(element=>element === document.activeElement), 'Back lost focus on the board opener');
    await member.goForward();
    await boardHeading.waitFor();
    await member.reload();
    await boardHeading.waitFor();
    assert(member.url() === boardUrl, 'Reload did not restore the board address');
    await member.locator(`button[data-action="open"][data-id="${childId}"]`).click();
    const detail = member.getByRole('dialog',{name:childTitle,exact:true});
    await detail.waitFor();
    assert(params().get('board') === parentId && params().get('task') === childId, 'Details discarded the board address');
    await member.reload();
    await detail.getByRole('heading',{name:childTitle,exact:true}).waitFor();
    await detail.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();
    await boardHeading.waitFor();
    assert(member.url() === boardUrl, 'Closing details did not restore the board address');
    const desktop = await page.context().newPage({viewport:{width:1366,height:850}});
    desktop.on('pageerror', error => errors.push(error.message));
    try {
      await desktop.goto(boardUrl);
      await desktop.getByRole('main').getByRole('heading',{name:parentTitle,exact:true}).waitFor();
      assert(new URL(desktop.url()).pathname === `/workspace/projects/${projectId}`, 'New tab opened the board under the wrong project');
    } finally { await desktop.close(); }
  }
  async function editField(dialog, label) {
    await dialog.getByRole('button',{name:`แก้ไข${label}`,exact:true}).click();
    const form = dialog.getByRole('form',{name:`แก้ไข${label}`,exact:true});
    await form.waitFor();
    return form;
  }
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
    return email;
  }
  async function verifyAdvisorInvitation(team, projectId, projectName, originalId) {
    const email = await register(advisor,'advisor');
    const invitations = `${main}/api/collaboration/invitations`;
    const shared = `${main}/workspace/shared`;
    const project = `${main}/api/projects/${projectId}`;
    const state = async () => (await advisor.request.get(`${main}/api/state?view=summary`)).json();
    await member.getByRole('button',{name:'จัดการคน',exact:true}).click();
    const people = member.getByRole('dialog',{name:`จัดการคน · ${projectName}`,exact:true});
    await people.getByRole('tab',{name:'เชิญผู้ช่วย',exact:true}).click();
    const panel = people.getByRole('tabpanel',{name:'เชิญผู้ช่วย',exact:true});
    const recipient = panel.getByRole('combobox',{name:/ค้นหาสมาชิกทีม/});
    await recipient.fill('Release QA owner');
    const suggestion = panel.getByRole('option',{name:'Release QA owner',exact:true});
    await suggestion.waitFor();
    assert(await suggestion.locator('.avatar').count() === 1, 'The person suggestion had no avatar or initials');
    assert(await people.evaluate(dialog=>dialog.getBoundingClientRect().height <= window.innerHeight * 0.96 + 1),
      'Person suggestions exceeded the modal height limit');
    await recipient.fill(email);
    const role = panel.getByRole('button',{name:'บทบาท',exact:true});
    const rolePosition = await role.evaluate(button=>button.getBoundingClientRect().top);
    await role.click();
    await panel.getByRole('option',{name:'ที่ปรึกษา',exact:true}).click();
    assert(Math.abs(rolePosition - await role.evaluate(button=>button.getBoundingClientRect().top)) <= 1,
      'The role button shifted after leaving the person search');
    const sent = member.waitForResponse(response=>response.url()===invitations && response.request().method()==='POST');
    await panel.getByRole('button',{name:'ส่งคำเชิญ',exact:true}).click();
    const sentResponse = await sent;
    assert(sentResponse.ok(), 'Could not send advisor invitation');
    const {id,status} = await sentResponse.json();
    assert(id && status === 'pending_approval', 'Advisor invitation did not require team approval');
    await panel.getByText('รอหัวหน้าทีมอนุมัติ',{exact:true}).waitFor();
    await people.getByRole('button',{name:'ปิด',exact:true}).click();
    const received = (await (await advisor.request.get(invitations)).json()).received;
    assert(!received.some(item=>item.id === id), 'Advisor saw the unapproved invitation');
    await page.goto(shared);
    await page.getByRole('button',{name:`อนุมัติ · ${projectName}`,exact:true}).click();
    await settleNotice(page,'บันทึกสถานะคำเชิญแล้ว');
    assert(!(await state()).sharedProjects.some(item=>item.id === projectId), 'Approval alone granted access to the project');
    await advisor.goto(shared);
    await advisor.getByRole('button',{name:`ยอมรับ · ${projectName}`,exact:true}).click();
    await settleNotice(advisor,'ตอบรับคำเชิญแล้ว');
    await advisor.getByRole('main').getByRole('heading',{name:projectName,exact:true}).waitFor();
    const accepted = await state();
    assert(accepted.sharedProjects.some(item=>item.id === projectId && item.advisor), 'Advisor could not open the accepted project');
    assert(!accepted.workspaces.some(item=>item.id === team), 'Accepting an advisor invitation added the guest to the team');
    assert(accepted.tasks.some(task=>task.id === originalId && task.canEdit === false), 'Advisor could edit an existing task');

    await advisor.getByRole('button',{name:'สร้างงาน',exact:true}).click();
    const create = advisor.getByRole('dialog',{name:'สร้างงาน · ที่ปรึกษา',exact:true});
    await create.getByRole('textbox',{name:'ชื่องาน',exact:true}).fill(`${subject} advisor task`);
    const description = 'รายละเอียดงานทดสอบสำหรับที่ปรึกษา';
    await create.getByRole('textbox',{name:'รายละเอียด',exact:true}).fill(description);
    const write = advisor.waitForResponse(response=>response.url()===`${project}/advisor-tasks` && response.request().method()==='POST');
    await create.getByRole('button',{name:'สร้างงาน',exact:true}).click();
    const created = await write;
    assert(created.status() === 201, 'Advisor could not create a task');
    const {id:createdId} = await created.json();
    const endpoint = `${main}/api/tasks/${createdId}`;
    const task = await (await page.request.get(endpoint)).json();
    assert(task.description === description && (await state()).tasks.some(item=>item.id === createdId && item.canEditAsAdvisor),
      'Advisor task details did not persist');
    assert((await advisor.request.patch(`${endpoint}/advisor-details`,{headers:{Origin:main},data:{version:task.version,status:'doing'}})).status() === 403,
      'Advisor could change workflow status');
    const revoked = await page.request.patch(`${invitations}/${id}`,{headers:{Origin:main},data:{action:'revoke'}});
    assert(revoked.ok() && (await advisor.request.get(endpoint)).status() === 404, 'Revocation left the advisor task accessible');
    await advisor.goto(`${shared}/projects/${projectId}?task=${createdId}`);
    await settleNotice(advisor,'ไม่พบงานนี้ หรือบัญชีนี้ไม่มีสิทธิ์เข้าถึง');
    assert(advisor.url() === shared, 'Revoked advisor link retained a protected project or task');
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
    await verifyBoardNavigation(projectId,projectName,parentId,parentTitle,childId,childTitle);

    const [ownerTask, memberTask] = await Promise.all([
      openTask(page,projectId,parentId,parentTitle), openTask(member,projectId,parentId,parentTitle),
    ]);
    const [titleForm, priorityForm] = await Promise.all([editField(ownerTask,'ชื่องาน'),editField(memberTask,'ความสำคัญ')]);
    const renamed = `${parentTitle} renamed`;
    await titleForm.getByRole('textbox',{name:'ชื่องาน',exact:true}).fill(renamed);
    await priorityForm.getByRole('button',{name:'ความสำคัญ',exact:true}).click();
    await member.getByRole('option',{name:'สูง',exact:true}).click();
    await priorityForm.getByRole('button',{name:'บันทึก',exact:true}).click();
    await memberTask.getByText('บันทึกความสำคัญแล้ว',{exact:true}).waitFor();
    await titleForm.getByRole('button',{name:'บันทึก',exact:true}).click();
    await ownerTask.getByRole('heading',{name:renamed,exact:true}).waitFor();
    const latest = async () => (await (await page.request.get(`${main}/api/state?view=summary&projectId=${projectId}`)).json()).tasks.find(task=>task.id===parentId);
    const changed = await latest();
    assert(changed.title === renamed && changed.priority === 'high', 'Different task fields did not preserve both edits');

    const currentMemberTask = await openTask(member,projectId,parentId,renamed);
    const [ownerNext, memberDraft] = await Promise.all([editField(ownerTask,'ชื่องาน'),editField(currentMemberTask,'ชื่องาน')]);
    const committed = `${parentTitle} committed`;
    const draftTitle = `${parentTitle} draft`;
    await ownerNext.getByRole('textbox',{name:'ชื่องาน',exact:true}).fill(committed);
    const draftInput = memberDraft.getByRole('textbox',{name:'ชื่องาน',exact:true});
    await draftInput.fill(draftTitle);
    await ownerNext.getByRole('button',{name:'บันทึก',exact:true}).click();
    await ownerTask.getByRole('heading',{name:committed,exact:true}).waitFor();
    await memberDraft.getByRole('button',{name:'บันทึก',exact:true}).click();
    await memberDraft.getByRole('button',{name:'ดูค่าล่าสุด',exact:true}).click();
    await memberDraft.locator('[data-conflict-preview]').getByText(committed,{exact:true}).waitFor();
    assert(await draftInput.inputValue() === draftTitle, 'Review discarded the conflicting task draft');
    await memberDraft.getByRole('button',{name:'ยกเลิก',exact:true}).click();
    assert((await latest()).title === committed, 'Review or cancellation changed the committed title');
    await currentMemberTask.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();
    await verifyAdvisorInvitation(team,projectId,projectName,parentId);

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
    const search = feedbackPanel.getByRole('searchbox',{name:'เลขอ้างอิงข้อเสนอแนะ',exact:true});
    await search.fill(reference);
    await search.press('Enter');
    await feedbackPanel.getByText('พบข้อเสนอแนะตรงกับเลขอ้างอิง',{exact:true}).waitFor();
    await feedbackPanel.locator('details[open]').getByText(reference,{exact:true}).waitFor();
    assert((await member.request.get(`${office}/api/admin/feedback?reference=${encodeURIComponent(reference)}`)).status() === 401,
      'Member could use the Office reference lookup');
    await search.fill(reference.slice(0,-1));
    await search.press('Enter');
    await feedbackPanel.getByText('ไม่พบข้อเสนอแนะสำหรับเลขอ้างอิงนี้',{exact:true}).waitFor();
    await feedbackPanel.getByRole('button',{name:'ล้างการค้นหา',exact:true}).click();
    await item.waitFor();
    assert(await search.inputValue() === '', 'Clearing the reference search did not restore the inbox');
    assert(await feedbackPanel.evaluate(element=>element.scrollWidth<=element.clientWidth+1), 'Office feedback overflowed mobile viewport');
    await page.goto(main+'/workspace/projects/'+projectId);
    await page.getByRole('heading',{name:projectName,exact:true}).waitFor();
    assert(!errors.length,errors.join('\n'));
    return {smtpVerifiedAccounts:3,joinedTeam:true,createdProject:true,subtaskSaved:true,boardNavigation:true,differentFieldsPreserved:true,sameFieldDraftPreserved:true,
      advisorApprovedWithoutTeamMembership:true,advisorPermissionsChecked:true,advisorRevoked:true,
      officeMatchedReceipt:true,officeReferenceLookup:true,memberDenied:401,
      skeletonHeight,rowHeight,emptyAndErrorDistinct:true,retainedDuringRefresh:true,viewports:[1366,340],pageErrors:errors.length};
  } finally {
    await advisorContext.close();
    await memberContext.close();
    await adminContext.close();
  }
}
