async (sessionPage, staging) => {
  const productionHosts = new Set(['me-team.me-prompt-technology.com','me-team-office.me-prompt-technology.com']);
  const stagingOrigin = value => {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/,'');
    const tunnel = ['127.0.0.1','localhost','[::1]'].includes(host);
    if (productionHosts.has(host) || url.username || url.password || url.pathname !== '/' || url.search || url.hash
      || (url.protocol !== 'https:' && !(tunnel && url.protocol === 'http:'))) {
      throw Error('Expected a staging origin or a loopback tunnel');
    }
    return url.origin;
  };
  const main = staging ? stagingOrigin(staging.main) : 'http://127.0.0.1:20420';
  const office = staging ? stagingOrigin(staging.office) : 'http://127.0.0.1:20404';
  if (staging && (main === office || new URL(sessionPage.url()).origin !== office)) {
    throw Error('Open the signed-in Office staging tab and use separate MeTeam and Office origins');
  }
  const mailbox = 'http://127.0.0.1:20425';
  const assert = (condition, message) => { if (!condition) throw Error(message); };
  const projectSettings = screen => screen.getByRole('dialog',{name:/^ตั้งค่าโปรเจกต์ · /});
  async function openProjectSettingsSection(screen,section) {
    await screen.getByRole('button',{name:/^ตั้งค่าโปรเจกต์/}).click();
    await projectSettings(screen).getByRole('button',{name:section,exact:true}).click();
    return projectSettings(screen);
  }
  async function readProbe(request, url, message) {
    const response = await request.get(url,{maxRedirects:0,timeout:10000});
    assert(response.status() === 200 && response.headers()['content-type']?.startsWith('application/json'),message);
    return response.json();
  }
  async function verifyAccountPair(mainRequest,officeRequest,{id,email}) {
    const state = await readProbe(mainRequest,`${main}/api/state?view=summary`,
      'MeTeam requires a signed-in test account for the database pairing check');
    const user = state.user;
    assert(typeof user?.id === 'string' && typeof user.email === 'string' && !user.demo && user.emailVerified === true
      && user.email.endsWith('@example.test') && (!id || user.id === id) && (!email || user.email === email),
    'The MeTeam session does not match the verified fixture account');
    const record = await readProbe(officeRequest,`${office}/api/admin/records/users/${encodeURIComponent(user.id)}`,
      'Office cannot find the MeTeam fixture account. Check that both apps use the same staging database');
    assert(record.entry?.id === user.id && record.entry.context === user.email,
      'Office returned a different fixture account. Check that both apps use the same staging database');
  }
  const request = sessionPage.request;
  const readiness = await Promise.all([main,office].map(origin=>readProbe(request,`${origin}/api/health/ready`,
    'Fixture not ready: ' + origin)));
  assert(readiness.every(item=>item.ok === true),'One or both applications are not ready');
  const mail = await readProbe(request,`${mailbox}/ready`,'The private release mailbox is unavailable');
  assert(mail.fixture === 'meteam-release-mailbox' && mail.lostAcknowledgement === true,
    'The private release mailbox lacks the lost acknowledgement fixture');
  if (staging) {
    const feedback = await readProbe(request,`${office}/api/admin/feedback?page=1`,
      'Office staging requires an administrator session in the selected browser');
    assert(feedback.total === 0 && Array.isArray(feedback.items) && feedback.items.length === 0,
      'The release smoke expects an empty staging feedback inbox');
    if (staging.fixtureAccountId) await verifyAccountPair(request,request,{id:staging.fixtureAccountId});
    if (staging.checkOnly) return {readiness:true,privateMailbox:true,officeAdmin:true,emptyFeedback:true,
      ...(staging.fixtureAccountId && {pairedFixtureAccount:true}), writes:0};
  }
  const nonce = Date.now().toString(36);
  const subject = `Release QA ${nonce}`;
  const password = `Release QA ${await sessionPage.evaluate(() => crypto.randomUUID())}`;
  const browser = sessionPage.context().browser();
  const desktop = { width: 1366, height: 850 };
  const adminContext = staging ? sessionPage.context() : await browser.newContext({ viewport: desktop });
  const ownerContext = staging ? await browser.newContext({ viewport: desktop }) : sessionPage.context();
  const memberContext = await browser.newContext({ viewport: { width: 340, height: 660 }, reducedMotion: 'reduce' });
  const advisorContext = await browser.newContext({ viewport: { width: 340, height: 660 }, reducedMotion: 'reduce' });
  const page = staging ? await ownerContext.newPage() : sessionPage;
  await page.setViewportSize(desktop);
  const admin = await adminContext.newPage();
  const member = await memberContext.newPage();
  const advisor = await advisorContext.newPage();
  const errors = [];
  for (const screen of [page, admin, member, advisor]) {
    screen.setDefaultTimeout(14000);
    screen.on('pageerror', error => errors.push(error.message));
  }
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
  async function verifyWorkspaceTitle(screen, name) {
    await screen.waitForLoadState('networkidle');
    assert(await screen.title() === `${name} · MeTeam` && await screen.locator('head > title').count() === 1,
      `The browser tab did not keep the title for ${name}`);
  }
  async function verifyProjectImportRecovery(email) {
    const endpoint = `${main}/api/projects/import`;
    const title = `import-${nonce}`;
    const openImport = async () => {
      await member.getByRole('button',{name:'นำเข้า GitHub',exact:true}).click();
      return member.getByRole('dialog',{name:'นำเข้าโปรเจกต์จาก GitHub',exact:true});
    };
    await member.goto(`${main}/workspace/mine`);
    const dialog = await openImport();
    await dialog.getByRole('button',{name:'พื้นที่ปลายทาง',exact:true}).click();
    await dialog.getByRole('listbox',{name:'พื้นที่ปลายทาง',exact:true}).getByRole('option',{name:/ · ส่วนตัว$/}).click();
    await dialog.locator('[data-import-paste]').fill(`https://github.com/release-fixture/${title}\nhttps://github.com/release-fixture/later-${nonce}`);
    await dialog.getByRole('button',{name:'เพิ่มจากลิงก์'}).click();
    await dialog.getByRole('group',{name:'กลุ่ม 2',exact:true}).getByRole('checkbox').uncheck();
    await dialog.getByRole('button',{name:'ตรวจพรีวิว',exact:true}).click();
    let originalRequest, originalProject;
    await member.route(endpoint,async route=>{
      originalRequest = route.request().postDataJSON().requestId;
      const saved = await route.fetch({maxRedirects:0});
      if (saved.ok()) originalProject = (await saved.json()).result.rows[0];
      await route.abort('connectionreset');
    },{times:1});
    await dialog.getByRole('button',{name:'บันทึกกลุ่มที่เลือก',exact:true}).click();
    const retry = dialog.getByRole('button',{name:'ตรวจผลหรือส่งชุดเดิมอีกครั้ง',exact:true});
    await retry.waitFor();
    assert(originalRequest && originalProject?.status === 'created','The import did not commit before the response was lost');

    await member.context().clearCookies({name:'meteam_session'});
    const unauthorized = member.waitForResponse(reply=>reply.url() === endpoint && reply.status() === 401);
    await retry.click();
    await unauthorized;
    const signIn = dialog.getByRole('button',{name:'เข้าสู่ระบบอีกครั้ง',exact:true});
    await signIn.waitFor();
    assert(await signIn.evaluate(button=>button === document.activeElement),'Sign-in recovery did not receive focus');
    await signIn.click();
    await member.locator('input[autocomplete="username"]').fill(email);
    await member.locator('input[autocomplete="current-password"]').fill(password);
    await member.getByRole('button',{name:'เข้าสู่ระบบ',exact:true}).click();
    await openImport();
    const recovered = member.waitForResponse(reply=>reply.url() === endpoint && reply.ok());
    await retry.click();
    const response = await recovered;
    const result = await response.json();
    assert(response.request().postDataJSON().requestId === originalRequest && result.result.rows[0].projectId === originalProject.projectId
      && result.result.rows[0].status === 'created','Reauthentication lost the original import request or receipt');
    await dialog.getByText('ตรวจผลแล้ว 1 กลุ่ม · เหลือ 1 กลุ่มในร่าง',{exact:true}).waitFor();
    assert(await dialog.getByRole('textbox',{name:'ชื่อโปรเจกต์',exact:true}).inputValue() === `later-${nonce}`,'The unselected import group was lost');
    await dialog.locator('.form-footer').getByRole('button',{name:'ปิด',exact:true}).click();
  }
  async function verifyBoardNavigation(projectId, projectName, parentId, parentTitle, childId, childTitle, cardId, cardTitle) {
    const projectHeading = member.getByRole('main').getByRole('heading',{name:projectName,exact:true});
    const boardHeading = member.getByRole('main').getByRole('heading',{name:parentTitle,exact:true});
    const boardButton = member.locator(`button[data-action="open"][data-id="${parentId}"]`);
    const childHeading = member.getByRole('main').getByRole('heading',{name:childTitle,exact:true});
    const params = () => new URL(member.url()).searchParams;
    async function expectChildBoard() {
      await childHeading.waitFor();
      assert(params().get('board') === childId && !params().has('task'),'Clicking the child must open its own board');
      assert(!await member.locator('.td-dialog[open]').count(),'Clicking the card opened a dialog');
    }
    await member.locator(`[data-row="${childId}"] .mt-card-id`).click();
    await expectChildBoard();
    await member.getByText('0 การ์ด · ปิดงานได้จากรายละเอียดงาน',{exact:true}).waitFor();
    await member.goBack();
    await projectHeading.waitFor();
    await member.locator(`button[data-action="task-details"][data-id="${parentId}"]`).press('Enter');
    const parentDetail = member.getByRole('dialog',{name:parentTitle,exact:true});
    await parentDetail.getByText('ทำงานย่อยให้เสร็จครบก่อนปิดงานนี้',{exact:true}).waitFor();
    assert(!await parentDetail.locator('[data-act="change-status"]').count(),'Parent can finish with a pending child');
    await parentDetail.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();
    await boardButton.press('Enter');
    await boardHeading.waitFor();
    const boardUrl = member.url();
    assert(params().get('board') === parentId, 'Opening a board did not update the URL');
    await member.goBack();
    await projectHeading.waitFor();
    assert(await boardButton.evaluate(element=>element === document.activeElement), 'Back lost focus on the board opener');
    await member.goForward();
    await boardHeading.waitFor();
    await member.reload();
    await boardHeading.waitFor();
    assert(member.url() === boardUrl, 'Reload did not restore the board address');
    await verifyWorkspaceTitle(member, parentTitle);
    const detail = member.getByRole('dialog',{name:cardTitle,exact:true});
    async function expectCardDetails() {
      await detail.waitFor();
      assert(params().get('board') === parentId && params().get('task') === cardId, 'Card click must keep the parent board');
      assert(!await detail.locator('[data-act="open-board"]').count(),'Board cards must not offer another board');
    }
    const card = member.locator(`[data-board-card="${cardId}"]`);
    const opener = card.locator('.mt-board-open');
    if (await card.getAttribute('data-board-drag-card')) {
      const bounds = await opener.boundingBox();
      assert(bounds,'The draggable card opener is not visible');
      const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
      await member.mouse.move(x,y);
      await member.mouse.down();
      try {
        await member.mouse.move(x + 12,y,{steps:4});
        await member.locator('.mt-board-drag-preview').waitFor();
      } finally { await member.mouse.up(); }
      assert(member.url() === boardUrl && !await detail.count(),'Releasing a drag over the same card opened its details');
    }
    await opener.click();
    await expectCardDetails();
    await detail.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();
    for (const selector of ['.mt-card-id','[data-action="task-details"]']) {
      await card.locator(selector).click();
      await expectCardDetails();
      await detail.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();
      assert(member.url() === boardUrl, 'Closing the card did not return to its board');
    }
    await card.locator('.mt-board-open').press('Enter');
    await expectCardDetails();
    await member.reload();
    await expectCardDetails();
    await detail.locator(`.td-checklist-link[data-id="${childId}"]`).waitFor();
    assert(!await detail.locator('[data-act="open-board"]').count(),'Nested board on card');
    assert(!await detail.getByText('แสดงเฉพาะบนบอร์ด',{exact:true}).count(),'Subtask still exposes board-only conversion');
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
  async function verifyProfile(boardTitle) {
    const boardUrl = member.url();
    const other = await memberContext.newPage();
    other.setDefaultTimeout(14000);
    other.on('pageerror', error => errors.push(error.message));
    const heading = (screen, name) => screen.getByRole('main').getByRole('heading',{name,exact:true});
    const back = screen => screen.getByRole('link',{name:'กลับพื้นที่ทำงาน',exact:true});
    const visibility = (screen, name) => screen.getByRole('checkbox',{name,exact:true});
    const bio = screen => screen.getByRole('textbox',{name:'เกี่ยวกับฉัน',exact:true});
    const name = screen => screen.getByRole('textbox',{name:'ชื่อที่แสดง',exact:true});
    async function openProfile(screen) {
      const menu = screen.getByRole('button',{name:'เปิดเมนู',exact:true});
      if (await menu.isVisible() && await menu.getAttribute('aria-expanded') === 'false') await menu.click();
      await screen.locator('button[data-action="account"]').click();
      await screen.getByRole('dialog',{name:'บัญชีผู้ใช้',exact:true})
        .getByRole('link',{name:'แก้ไขโปรไฟล์',exact:true}).click();
      await heading(screen,'แก้ไขโปรไฟล์').waitFor();
      assert(new URL(screen.url()).pathname === '/workspace/profile', 'Profile editing did not open its own page');
    }
    async function saveProfile(screen, status = 200) {
      const pending = screen.waitForResponse(response => response.url() === main+'/api/profile' && response.request().method() === 'PATCH');
      await screen.getByRole('button',{name:'บันทึกโปรไฟล์',exact:true}).click();
      const response = await pending;
      assert(response.status() === status, `Profile save returned ${response.status()}, expected ${status}`);
      if (status === 200) await screen.getByRole('status').getByText('บันทึกโปรไฟล์แล้ว',{exact:true}).waitFor();
      return response;
    }
    try {
      await other.setViewportSize(desktop);
      await other.goto(boardUrl);
      await heading(other,boardTitle).waitFor();
      await Promise.all([openProfile(member),openProfile(other)]);
      const aboutVisibility = 'แสดงข้อความเกี่ยวกับฉัน';
      const photoVisibility = 'แสดงรูปในหน้าโปรไฟล์สมาชิก';
      await visibility(member,aboutVisibility).uncheck();
      await visibility(other,photoVisibility).uncheck();
      await saveProfile(other);
      await saveProfile(member);
      assert(!await visibility(member,photoVisibility).isChecked() && !await visibility(member,aboutVisibility).isChecked(),
        'Separate visibility edits did not survive');

      const savedBio = 'Release QA saved bio';
      const memberDraft = 'Release QA bio draft';
      const nextName = 'Release QA contributor';
      await bio(other).fill(savedBio);
      await bio(member).fill(memberDraft);
      await name(member).fill(nextName);
      await saveProfile(other);
      const conflict = await saveProfile(member,409);
      assert((await conflict.json()).code === 'profile_edit_conflict', 'Profile did not report the field conflict');
      const review = member.getByRole('region',{name:'ค่าที่บันทึกล่าสุด',exact:true});
      await review.getByText(savedBio,{exact:true}).waitFor();
      assert(await bio(member).inputValue() === memberDraft && await name(member).inputValue() === nextName,
        'Profile lost a draft before review');
      await review.getByRole('button',{name:'ใช้ค่าล่าสุดในช่องที่ชนกัน',exact:true}).press('Enter');
      assert(await bio(member).inputValue() === savedBio && await name(member).inputValue() === nextName,
        'Resolving the bio conflict discarded the independent name edit');
      await saveProfile(member);
      await member.reload();
      await heading(member,'แก้ไขโปรไฟล์').waitFor();
      assert(await name(member).inputValue() === nextName && await bio(member).inputValue() === savedBio,
        'Reload did not restore the resolved profile');
      assert(new URL(await back(member).getAttribute('href'),main).href === boardUrl, 'Profile reload lost the return address');
      await back(member).press('Enter');
      await heading(member,boardTitle).waitFor();
      assert(member.url() === boardUrl, 'Profile Back did not restore the team task board');
    } finally { await other.close(); }
  }
  async function verifyMemberProfile(team,projectId) {
    const summary = `${main}/api/state?view=summary&projectId=${projectId}`;
    const ownerSession = await page.request.get(summary);
    const {id:ownerId,name:ownerName} = (await ownerSession.json()).user;
    const bio = 'รายละเอียดสำหรับทีมทดสอบ';
    const detail = {label:'บทบาทในทีม',value:'ประสานงานทดสอบ',visible:true};
    const privateDetail = {label:'ข้อมูลส่วนตัว',value:'private release fixture',visible:false};
    const write = async data => {
      const response = await page.request.patch(`${main}/api/profile`,{headers:{Origin:main},data});
      assert(response.ok(),'Could not change the fixture profile visibility');
    };
    await write({bio,profileDetails:[detail,privateDetail]});
    const endpoint = `${main}/api/workspaces/${team}/members/${ownerId}/profile`;
    let profileReads = 0, releaseFailure;
    const held = new Promise(resolve=>{releaseFailure=resolve;});
    const intercept = async route => {
      if (++profileReads !== 1) return route.continue();
      await held;
      await route.fulfill({status:503,json:{error:'Release QA temporary profile failure'}});
    };
    await member.route(endpoint,intercept);
    try {
      const summaryReply = member.waitForResponse(response=>{
        const url = new URL(response.url());
        return url.origin === main && url.pathname === '/api/state' && url.searchParams.get('projectId') === projectId && response.ok();
      });
      await member.goto(`${main}/workspace/projects/${projectId}`);
      const snapshot = await (await summaryReply).json();
      const peer = snapshot.people.find(person=>person.id === ownerId);
      assert(peer.name === ownerName && peer.bio === undefined && peer.profileDetails === undefined,'The board carried the member profile details');
      const menu = member.getByRole('button',{name:'เปิดเมนู',exact:true});
      if (await menu.isVisible() && await menu.getAttribute('aria-expanded') === 'false') await menu.click();
      await member.getByRole('button',{name:'ทีมและสมาชิก',exact:true}).click();
      const roster = member.getByRole('dialog',{name:'สมาชิกในพื้นที่ทำงาน',exact:true});
      const person = roster.locator(`[data-person="${ownerId}"]`);
      await person.waitFor();
      assert(profileReads === 0,'The workspace or roster retrieved member details before anyone opened them');

      await person.press('Enter');
      const profile = member.getByRole('dialog',{name:'โปรไฟล์สมาชิก',exact:true});
      await profile.getByRole('status').getByText('กำลังโหลดโปรไฟล์สมาชิก…',{exact:true}).waitFor();
      assert(await profile.locator('.content-skeleton .skeleton-stack').getAttribute('aria-hidden') === 'true','The skeleton exposed its decorative shapes');
      assert(!await profile.getByText('ยังไม่มีรายละเอียดโปรไฟล์',{exact:true}).count(),'An in-flight profile appeared empty');
      releaseFailure();
      await profile.getByRole('status').getByText('โหลดโปรไฟล์สมาชิกไม่ได้',{exact:true}).waitFor();
      await profile.getByRole('button',{name:'ลองโหลดอีกครั้ง',exact:true}).press('Enter');
      await profile.getByText(bio,{exact:true}).waitFor();
      await profile.getByText(detail.value,{exact:true}).waitFor();
      assert(!await profile.getByText(privateDetail.value,{exact:true}).count() && profileReads === 2,'Retry exposed hidden details or made extra requests');
      assert(await profile.evaluate(dialog=>dialog.scrollWidth <= dialog.clientWidth),'The member profile overflowed the mobile dialog');
      await profile.getByRole('button',{name:'กลับไปที่สมาชิก',exact:true}).click();
      assert(await person.evaluate(button=>button === document.activeElement),'Returning to members did not restore focus on the member');

      await write({profileDisplay:{showBio:false},profileDetails:[{...detail,visible:false},privateDetail]});
      await person.press('Enter');
      await profile.getByText('ยังไม่มีรายละเอียดโปรไฟล์',{exact:true}).waitFor();
      assert(!await profile.getByText(bio,{exact:true}).count() && profileReads === 3,'Reopening the profile did not use the latest visibility');
      await profile.getByRole('button',{name:'ปิด',exact:true}).click();
    } finally {
      releaseFailure();
      await member.unroute(endpoint,intercept);
    }
  }
  async function register(screen, role) {
    const email = `qa-${role}-${nonce}@example.test`;
    await screen.goto(main + '/register');
    assert(new URL(screen.url()).origin === main, 'Registration redirected away from MeTeam staging');
    await screen.getByRole('textbox',{name:'ชื่อที่แสดง',exact:true}).fill(`Release QA ${role}`);
    await screen.getByRole('textbox',{name:'อีเมล',exact:true}).fill(email);
    await screen.getByRole('textbox',{name:'ชื่อผู้ใช้',exact:true}).fill(`qa${role}${nonce}`);
    await screen.getByRole('textbox',{name:'รหัสผ่าน',exact:true}).fill(password);
    await screen.getByRole('textbox',{name:'ยืนยันรหัสผ่าน',exact:true}).fill(password);
    await screen.getByRole('button',{name:'สมัครสมาชิก',exact:true}).click();
    await screen.getByRole('heading',{name:'ยืนยันอีเมล',exact:true}).waitFor();
    const delivered = await screen.request.get(`${mailbox}/code?recipient=${encodeURIComponent(email)}`,{maxRedirects:0});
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
  async function verifyBackgroundInbox(team, projectId, projectName, taskId, taskTitle, recipient) {
    const endpoint = path => url => url.origin === main && url.pathname === `/api/${path}`;
    const notices = endpoint('notifications');
    const invitations = endpoint('collaboration/invitations');
    const state = endpoint('state');
    const board = url => state(url) && url.searchParams.get('projectId') === projectId;
    const requestFor = match => member.waitForRequest(request => request.method() === 'GET' && match(new URL(request.url())));
    const responseFor = match => member.waitForResponse(response => response.request().method() === 'GET' && match(new URL(response.url())));
    const nextRequest = new Map();
    const heldRequests = new Set();
    const endpoints = url => notices(url) || invitations(url) || board(url);
    const intercept = async route => {
      const url = new URL(route.request().url());
      const match = [...nextRequest.keys()].find(test=>test(url));
      if (!match || route.request().method() !== 'GET') return route.continue();
      const handler = nextRequest.get(match);
      nextRequest.delete(match);
      const pending = handler(route);
      heldRequests.add(pending);
      try { await pending; }
      finally { heldRequests.delete(pending); }
    };
    const releases = [];
    function holdNext(match) {
      let entered, release;
      const started = new Promise(resolve=>{entered=resolve;});
      const pending = new Promise(resolve=>{release=resolve;});
      releases.push(release);
      nextRequest.set(match,async route=>{
        entered();
        await pending;
        await route.continue();
      });
      return {started,release};
    }
    const focus = () => member.evaluate(()=>window.dispatchEvent(new Event('focus')));
    const projectPath = `${main}/workspace/projects/${projectId}`;
    const headers = {Origin:main};
    const bell = member.locator('button.notify[data-page="inbox"]');
    await member.route(endpoints,intercept);
    const notificationWait = holdNext(notices);
    const invitationWait = holdNext(invitations);
    try {
      await Promise.all([requestFor(notices),requestFor(invitations),member.goto(`${projectPath}?task=${taskId}`)]);
      const details = member.getByRole('dialog',{name:taskTitle,exact:true});
      await details.getByRole('heading',{name:taskTitle,exact:true}).waitFor();
      await details.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();
      await member.getByRole('main').getByRole('heading',{name:projectName,exact:true}).waitFor();
      await Promise.all([notificationWait.started,invitationWait.started]);
      assert(await bell.getAttribute('aria-label') === 'การแจ้งเตือน', 'The unread count appeared before the inbox loaded');
      notificationWait.release();
      invitationWait.release();
      await member.getByRole('button',{name:/^การแจ้งเตือน \d+ รายการที่ยังไม่อ่าน$/}).waitFor();

      const projectReply = await page.request.post(`${main}/api/projects`,{headers,data:{workspaceId:team,name:`${subject} inbox project`}});
      assert(projectReply.status() === 201, 'Could not create the invitation fixture project');
      const project = await projectReply.json();
      const memberState = await member.request.get(`${main}/api/state?view=summary&projectId=${projectId}`);
      const person = (await memberState.json()).user;
      await member.bringToFront();
      const pendingBoard = holdNext(board);
      await Promise.all([responseFor(notices),responseFor(invitations),requestFor(board),pendingBoard.started,focus()]);
      const posted = await page.request.post(`${main}/api/tasks/${taskId}/comments`,{headers,data:{
        bodyHtml:`<p><span data-mention-id="${person.id}">@ทดสอบ</span> ${subject}</p>`,
      }});
      assert(posted.status() === 201,'Could not post the notification fixture mention');
      const {id:commentId} = await posted.json();
      const invited = await page.request.post(`${main}/api/collaboration/invitations`,{headers,data:{
        scopeType:'project',scopeId:project.id,role:'responsible',identifier:recipient,
      }});
      const invitation = await invited.json();
      assert(invited.ok() && invitation.status === 'pending_acceptance', 'Could not send the invitation fixture');
      const [feed,queue] = await Promise.all(['notifications','collaboration/invitations'].map(async path => {
        const response = await member.request.get(`${main}/api/${path}?includeAccount=1`);
        assert(response.ok(),`Could not read the ${path} fixture`);
        return response.json();
      }));
      assert(feed.items.some(item=>item.commentId === commentId && item.kind === 'mention' && !item.alreadyRead),
        'Fixture did not create an unread mention');
      const unread = feed.items.filter(item=>!item.alreadyRead).length;

      // Simulate a stale workspace after a different account signs in from another tab.
      for (const [match,body] of [[notices,feed],[invitations,queue]]) {
        assert(body.accountId === person.id,'A background feed lacked its authenticated account');
        nextRequest.set(match,route=>route.fulfill({json:{...body,accountId:'different-fixture-account'}}));
      }
      await Promise.all([responseFor(notices),responseFor(invitations),focus()]);
      const badge = member.locator('[data-collaboration-count]');
      assert(await bell.getAttribute('aria-label') === 'การแจ้งเตือน 0 รายการที่ยังไม่อ่าน'
        && (await badge.textContent()).trim() === '0','A feed for another account changed the badges');

      await focus();
      await member.getByRole('button',{name:`การแจ้งเตือน ${unread} รายการที่ยังไม่อ่าน`,exact:true}).waitFor();
      await badge.filter({hasText:/^1$/}).waitFor({state:'attached'});
      const boardReply = responseFor(board);
      pendingBoard.release();
      await boardReply;

      await bell.click();
      await member.getByRole('main').getByRole('heading',{name:'การแจ้งเตือน',exact:true}).waitFor();
      await member.locator('.inbox-row[data-unread="true"]').filter({hasText:taskTitle}).first().waitFor();
      assert((await member.locator('.inbox-row[data-unread="true"]').count()) === unread,'The inbox and the unread badge disagree');
      await member.getByRole('button',{name:'อ่านทั้งหมด',exact:true}).click();
      await member.getByRole('button',{name:'การแจ้งเตือน 0 รายการที่ยังไม่อ่าน',exact:true}).waitFor();
      await member.goto(`${main}/workspace/shared?collaboration=${invitation.id}`);
      await member.locator('[data-collaboration-queue]').getByText(`${subject} inbox project`,{exact:true}).waitFor();
      return project.id;
    } finally {
      releases.forEach(release=>release());
      await Promise.allSettled(heldRequests);
      await member.unroute(endpoints,intercept);
    }
  }
  async function verifyInvitationAfterDisconnect(projectId, projectName) {
    const endpoint = `${main}/api/collaboration/invitations`;
    const recipient = `qa-lost-ack-${nonce}@example.test`;
    const pending = 'ยังยืนยันผลการส่งอีเมลไม่ได้';
    const count = async () => {
      const response = await page.request.get(`${mailbox}/delivery-count?recipient=${encodeURIComponent(recipient)}`,{maxRedirects:0});
      assert(response.ok(), 'Could not count test deliveries');
      return (await response.json()).count;
    };
    const open = async () => {
      const dialog = await openProjectSettingsSection(page,'จัดการคน');
      await dialog.getByRole('tab',{name:'เชิญผู้มีส่วนร่วม',exact:true}).click();
      return dialog.getByRole('tabpanel',{name:'เชิญผู้มีส่วนร่วม',exact:true});
    };
    const address = panel => panel.getByRole('combobox',{name:'อีเมลหรือชื่อผู้ใช้',exact:true});
    const submit = panel => panel.getByRole('button',{name:'ส่งคำเชิญ',exact:true});
    const choose = async (panel, field, option) => {
      await panel.getByRole('button',{name:field,exact:true}).click();
      await page.getByRole('option',{name:option,exact:true}).click();
    };
    await page.goto(`${main}/workspace/projects/${projectId}`);
    const availability = await page.request.get(endpoint,{maxRedirects:0});
    assert(availability.ok() && (await availability.json()).emailAvailable === true,
      'Invitation email is unavailable. Check APP_BASE_URL and the fixture SMTP configuration.');
    const form = await open();
    await address(form).fill(recipient);
    await choose(form,'บทบาท','ที่ปรึกษา');
    await choose(form,'วิธีส่ง','ส่งทางอีเมล');
    let original, requestId;
    const loseResponse = async route => {
      if (route.request().method() !== 'POST') return route.continue();
      requestId = route.request().postDataJSON().requestId;
      original = await (await route.fetch()).json();
      await route.abort('connectionreset');
    };
    await page.route(endpoint,loseResponse);
    try {
      await submit(form).click();
      await form.getByRole('alert').getByText(/ยังยืนยันผลการส่งคำเชิญไม่ได้/).waitFor();
    } finally { await page.unroute(endpoint,loseResponse); }
    assert(requestId && original?.id && original.deliveryUnconfirmed && await count() === 1,
      'Expected one message to reach the SMTP fixture without an acknowledgement');

    await page.reload();
    const reopened = await open();
    await reopened.getByRole('status').getByText(/คำเชิญครั้งก่อนยังรอตรวจผล/).waitFor();
    assert(await address(reopened).inputValue() === recipient && await count() === 1,
      'Reload did not retain the recipient or automatically sent another email');
    const [receipt] = await Promise.all([
      page.waitForResponse(response=>response.url()===endpoint && response.request().method()==='POST'),
      submit(reopened).click(),
    ]);
    const replayed = await receipt.json();
    assert(receipt.ok() && receipt.request().postDataJSON().requestId === requestId
      && replayed.id === original.id && replayed.deliveryUnconfirmed && await count() === 1,
      'Recovering the original invitation changed the outcome or sent another email');
    await reopened.getByRole('status').getByText(new RegExp(pending)).waitFor();

    await page.goto(`${main}/workspace/shared?collaboration=${original.id}`);
    const resend = page.getByRole('button',{name:`ส่งอีเมลอีกครั้ง · ${projectName}`,exact:true});
    const row = page.getByRole('listitem').filter({has:resend});
    await row.getByText(pending,{exact:true}).waitFor();
    await row.getByRole('button',{name:'คัดลอกลิงก์',exact:true}).waitFor();
    const confirm = page.getByRole('dialog',{name:'ส่งอีเมลอีกครั้ง',exact:true});
    await resend.click();
    await confirm.getByText(/ผู้รับอาจได้รับอีเมลซ้ำ/).waitFor();
    await confirm.getByRole('button',{name:'กลับ',exact:true}).click();
    assert(await count() === 1, 'Dismissed resend sent a message');
    await resend.click();
    const [delivery] = await Promise.all([
      page.waitForResponse(response=>response.url()===endpoint+'/'+original.id && response.request().method()==='PATCH'),
      confirm.getByRole('button',{name:'ส่งอีเมลอีกครั้ง',exact:true}).click(),
    ]);
    assert(delivery.ok() && !(await delivery.json()).deliveryUnconfirmed && await count() === 2,
      'Explicitly confirmed resend should deliver one additional message');
    await settleNotice(page,'บันทึกสถานะคำเชิญแล้ว');
    await row.getByText(pending,{exact:true}).waitFor({state:'hidden'});
  }
  async function verifyPublicationRecovery(workspaceId, projectId, taskTitle, childTitle) {
    const project = `${main}/workspace/projects/${projectId}`;
    const endpoint = `${main}/api/projects/${projectId}/publication`;
    const dialog = projectSettings;
    const title = screen => dialog(screen).getByRole('textbox',{name:'ชื่อที่จะแสดง',exact:true});
    const reason = (screen, name) => dialog(screen).getByRole('textbox',{name,exact:true});
    const open = async screen => {
      const settings = await openProjectSettingsSection(screen,'การเข้าถึงและแชร์');
      const panel = settings.locator('details[data-access-public]');
      if (await panel.getAttribute('open') === null) await panel.locator(':scope > summary').click();
    };
    const reload = async screen => { await screen.reload(); await open(screen); };
    const heading = (screen, name) => dialog(screen).getByRole('heading',{name,exact:true});
    const button = (screen, name) => dialog(screen).getByRole('button',{name,exact:true});
    const preview = async (screen, name) => {
      await button(screen,'ดูตัวอย่าง').click();
      await dialog(screen).getByRole('region',{name:'ตัวอย่างหน้าสาธารณะ'}).getByRole('heading',{name,exact:true}).waitFor();
    };
    const status = (screen, message) => dialog(screen).getByRole('status').getByText(message,{exact:true}).waitFor();
    const confirmed = 'ยืนยันคำขอก่อนหน้าแล้ว ตอนนี้กำลังแสดงสถานะล่าสุด';
    const first = `${subject} public first`;
    const revised = `${subject} public revision`;
    const submitLabel = 'ส่งคำขอเผยแพร่';
    const privateTitle = `${subject} restricted publication task`;
    const restricted = await page.request.post(`${main}/api/tasks`,{
      headers:{Origin:main},data:{workspaceId,projectId,title:privateTitle},
    });
    assert(restricted.status() === 201,'Could not create a restricted publication fixture');
    const access = `${main}/api/tasks/${(await restricted.json()).id}/work-access`;
    const {revision} = await (await page.request.get(access)).json();
    assert((await page.request.patch(access,{headers:{Origin:main},data:{revision,memberIds:[]}})).ok(),
      'Could not restrict the publication fixture');
    const anonymous = await browser.newContext();
    const guest = await anonymous.newPage();
    guest.setDefaultTimeout(14000);
    guest.on('pageerror', error=>errors.push(error.message));

    async function interruptThenRetry(screen, method, submit) {
      const ids = [];
      let committed = false;
      const interrupt = async route => {
        if (route.request().method() !== method) return route.continue();
        ids.push(route.request().postDataJSON().requestId);
        // Lose the first request before it reaches MeTeam, and the second response after it commits.
        if (ids.length === 2) committed = (await route.fetch({maxRedirects:0})).ok();
        await route.abort('connectionreset');
      };
      await screen.route(endpoint,interrupt);
      try {
        await submit(false);
        await dialog(screen).getByRole('alert').getByText(/ยังยืนยันผลไม่ได้/).waitFor();
        await reload(screen);
        await status(screen,'ยังยืนยันคำขอก่อนหน้าไม่ได้ ตรวจสถานะล่าสุดก่อนลองอีกครั้ง');
        assert(ids.length === 1,'Reload repeated a publication mutation');
        await submit(true);
        await dialog(screen).getByRole('alert').getByText(/ยังยืนยันผลไม่ได้/).waitFor();
        assert(committed && ids.length === 2 && /^[a-f0-9]{32}$/.test(ids[0]) && ids[0] === ids[1],
          'Publication retry did not commit with its original request ID');
        await reload(screen);
        await status(screen,confirmed);
        assert(ids.length === 2,'Confirming the saved publication sent another mutation');
      } finally { await screen.unroute(endpoint,interrupt); }
    }

    try {
      await member.goto(project);
      await open(member);
      await title(member).fill(first);
      assert(!await dialog(member).locator('[data-publication-search], input[name="taskId"]').count(),
        'Publication still asks the member to select tasks');
      const includeStatus = dialog(member).getByRole('checkbox',{name:'แสดงสถานะของงาน',exact:true});
      await includeStatus.check();
      await preview(member,first);
      const previewRegion = dialog(member).getByRole('region',{name:'ตัวอย่างหน้าสาธารณะ'});
      await previewRegion.getByText(taskTitle,{exact:true}).waitFor();
      await previewRegion.getByText(childTitle,{exact:true}).waitFor();
      await includeStatus.uncheck();
      assert(await button(member,submitLabel).isDisabled(),'Changing the status option left the request enabled');
      await status(member,'ร่างเปลี่ยนแล้ว กดดูตัวอย่างอีกครั้งก่อนส่งคำขอ');
      await includeStatus.check();
      await reload(member);
      assert(await title(member).inputValue() === first && await includeStatus.isChecked(),'Reload lost the unpublished draft');
      await interruptThenRetry(member,'POST',async () => {
        assert(await button(member,submitLabel).isDisabled(),'A restored draft bypassed preview');
        await preview(member,first);
        await button(member,submitLabel).click();
      });
      await heading(member,'รออนุมัติเผยแพร่').waitFor();
      assert((await guest.request.get(endpoint,{maxRedirects:0})).status() === 401,'Anonymous visitor could read the review');

      await page.goto(project);
      await open(page);
      const reviewReason = 'เหตุผลในการตัดสิน';
      const approvedReason = 'ผ่านการตรวจของเจ้าของทีม';
      await reason(page,reviewReason).fill(approvedReason);
      await interruptThenRetry(page,'PATCH',async restored => {
        if (restored) assert(await reason(page,reviewReason).inputValue() === approvedReason,'The pending approval reason was lost');
        await button(page,'อนุมัติเผยแพร่').click();
      });
      const publicLink = () => dialog(page).getByRole('link',{name:'เปิดหน้าสาธารณะ',exact:true}).getAttribute('href');
      const url = new URL(await publicLink(),main);
      assert(url.origin === main && url.pathname.startsWith('/public/projects/'),'Expected a public link on the staging origin');
      assert((await guest.goto(url.href)).status() === 200,'Approved public link did not open');
      await guest.getByRole('heading',{name:first,exact:true}).waitFor();
      await guest.getByText(taskTitle,{exact:true}).waitFor();
      await guest.getByText(childTitle,{exact:true}).waitFor();
      assert(!await guest.getByText(privateTitle,{exact:true}).count(),'Public page exposed a restricted task');

      await reload(member);
      await button(member,'แก้ไขหน้าสาธารณะ').click();
      await title(member).fill(revised);
      await preview(member,revised);
      await button(member,'ส่งฉบับแก้ให้อนุมัติ').click();
      await heading(member,'ฉบับแก้รออนุมัติ').waitFor();
      await guest.reload();
      await guest.getByRole('heading',{name:first,exact:true}).waitFor();
      assert(!await guest.getByRole('heading',{name:revised,exact:true}).count(),'Pending revision appeared on the public link');

      await button(page,'โหลดสถานะล่าสุด').click();
      await reason(page,'เหตุผลสำหรับฉบับแก้').fill('อนุมัติฉบับแก้ในการทดสอบ');
      await button(page,'อนุมัติฉบับแก้').click();
      await heading(page,'ฉบับแก้รออนุมัติ').waitFor({state:'hidden'});
      assert(new URL(await publicLink(),main).href === url.href,'Approval changed the public link');
      await guest.reload();
      await guest.getByRole('heading',{name:revised,exact:true}).waitFor();

      await reason(page,reviewReason).fill('จบการทดสอบ');
      await button(page,'เพิกถอนการเผยแพร่').click();
      await heading(page,'เพิกถอนแล้ว').waitFor();
      assert((await guest.reload()).status() === 404,'Revoked link still served a public page');
      const history = await page.request.get(`${main}/api/projects/${projectId}/audit?entity=sharing`,{maxRedirects:0});
      assert(history.ok(),'Team owner could not read the sharing audit');
      const actions = (await history.json()).events.map(event=>event.action).filter(action=>action.startsWith('publish-'));
      assert(JSON.stringify(actions) === JSON.stringify([
        'publish-revoke','publish-revision-approve','publish-revision-request','publish-approve','publish-request',
      ]),'Expected exactly one audit event per publication change');
      const countNotices = async (screen, kind) => {
        const inbox = await screen.request.get(`${main}/api/notifications`,{maxRedirects:0});
        assert(inbox.ok(),'Could not read publication notifications');
        return (await inbox.json()).items.filter(item=>item.kind === kind && item.projectId === projectId).length;
      };
      assert(await countNotices(page,'publication-request') === 2 && await countNotices(member,'publication-approved') === 2,
        'Expected one notification for each publication request and approval');
      await button(member,'ปิด').click();
    } finally { await anonymous.close(); }
  }
  async function verifySequenceReview(workspaceId, projectId) {
    const projectUrl = `${main}/workspace/projects/${projectId}`;
    const endpoint = `${main}/api/projects/${projectId}/sequence`;
    const stateUrl = `${main}/api/state?view=summary&projectId=${projectId}`;
    const headers = {Origin:main};
    const create = async (title, parentId) => {
      const response = await page.request.post(main+'/api/tasks',{headers,data:{title,workspaceId,projectId,parentId}});
      assert(response.status() === 201,'Could not create the sequence fixture');
      return {id:(await response.json()).id,title};
    };
    const work = await create(`${subject} dependency target`);
    const card = await create(`${subject} scoped card`,work.id);
    const dropped = await create(`${subject} dropped prerequisite`);
    const kept = await create(`${subject} draft prerequisite`);
    const latest = await create(`${subject} other tab prerequisite`);
    const drafting = await page.context().newPage();
    await drafting.setViewportSize({width:340,height:660});
    drafting.setDefaultTimeout(14000);
    drafting.on('pageerror',error=>errors.push(error.message));
    const dialog = drafting.getByRole('dialog',{name:/^ลำดับงาน/});
    const selected = task=>dialog.getByRole('checkbox',{name:task.title,exact:true});
    const save = dialog.getByRole('button',{name:'บันทึกลำดับงาน',exact:true});
    let writes = 0;
    drafting.on('request',request=>{ if (request.url() === endpoint && request.method() === 'PATCH') writes++; });
    async function saveSequence(status) {
      const [response] = await Promise.all([
        drafting.waitForResponse(result=>result.url() === endpoint && result.request().method() === 'PATCH'),
        save.click(),
      ]);
      assert(response.status() === status,'Unexpected sequence save response: '+response.status());
      return response.request().postDataJSON();
    }
    try {
      await drafting.goto(projectUrl);
      await drafting.getByRole('button',{name:'ลำดับงาน',exact:true}).click();
      await dialog.getByRole('button',{name:'งานที่จะกำหนดลำดับ',exact:true}).click();
      await dialog.getByRole('option',{name:work.title,exact:true}).click();
      await selected(dropped).check();
      await selected(kept).check();
      const state = await (await page.request.get(stateUrl)).json();
      const version = state.tasks.find(task=>task.id === dropped.id).version;
      assert((await page.request.delete(`${main}/api/tasks/${dropped.id}`,{headers,data:{version}})).ok(),'Could not remove the obsolete prerequisite');
      assert((await page.request.patch(endpoint,{headers,data:{executionMode:'sequential',taskId:work.id,dependencyChanges:{add:[latest.id],remove:[]}}})).ok(),
        'Could not change execution mode and add the other prerequisite');
      await saveSequence(409);
      await dialog.getByRole('alert').getByText(/งานที่เลือกถูกย้าย ลบ หรือเปลี่ยนสิทธิ์/).waitFor();
      assert(await selected(kept).isChecked(),'Rejected save discarded the valid part of the draft');
      await dialog.getByRole('button',{name:'ดูข้อมูลลำดับล่าสุด',exact:true}).click();
      await dialog.getByRole('status').getByText(/มีงานในร่าง 1 รายการ/).waitFor();
      assert(writes === 1 && !await selected(dropped).count() && await selected(kept).isChecked() && await selected(latest).isChecked(),
        'Reading the latest sequence wrote changes or lost a valid prerequisite');
      const mode = dialog.getByRole('button',{name:'รูปแบบการทำงาน',exact:true});
      assert((await mode.innerText()).includes('ต่อเนื่องตามงานที่ต้องรอ'),'The stale draft still shows an old execution mode');
      const saved = await saveSequence(200);
      assert(!Object.hasOwn(saved,'executionMode') && saved.dependencyChanges.add.join() === kept.id && !saved.dependencyChanges.remove.length,
        'Saving the reviewed sequence wrote a field or prerequisite the user did not change');
      await dialog.waitFor({state:'hidden'});
      const after = await (await page.request.get(stateUrl)).json();
      const target = after.tasks.find(task=>task.id === work.id);
      assert(target.dependencyIds.join() === [latest.id,kept.id].join() && target.waitingFor.length === 2,
        'The saved target did not retain both prerequisites');
      return {work,card,visibleWork:latest};
    } finally { await drafting.close(); }
  }

  async function verifyMovedWorkAudit(workspaceId, source, work, card, visibleTaskTitle) {
    const headers = {Origin:main};
    const task = `${main}/api/tasks/${work.id}`;
    const access = task+'/work-access';
    const projectUrl = id=>`${main}/workspace/projects/${id}`;
    const dialog = screen=>screen.getByRole('dialog',{name:/^ประวัติโปรเจกต์/});
    const panel = screen=>dialog(screen).locator('[data-audit-events]');
    const filter = screen=>dialog(screen).getByRole('button',{name:'งานหรือการ์ด',exact:true});
    const open = async (screen, id)=>{
      await screen.goto(projectUrl(id));
      await screen.getByRole('button',{name:'ประวัติโปรเจกต์',exact:true}).click();
      await filter(screen).waitFor();
    };
    const created = await member.request.post(main+'/api/projects',{headers,data:{workspaceId,name:`${subject} audit destination`}});
    assert(created.status() === 201,'Could not create the audit destination');
    const destination = (await created.json()).id;
    const {version} = await (await page.request.get(task)).json();
    assert((await page.request.patch(task,{headers,data:{version,projectId:destination}})).ok(),'Could not move the work fixture');
    const memberState = await (await member.request.get(main+'/api/state?view=summary')).json();
    const updateAccess = async memberIds=>{
      const {revision} = await (await page.request.get(access)).json();
      assert((await page.request.patch(access,{headers,data:{revision,memberIds}})).ok(),'Could not set audit fixture access');
    };
    await updateAccess([memberState.user.id]);
    await open(page,source);
    await panel(page).getByText(`การ์ด · ${card.title}`,{exact:true}).first().waitFor();
    await open(member,source);
    await panel(member).getByText(`งานหลัก · ${visibleTaskTitle}`,{exact:true}).first().waitFor();
    assert(!await dialog(member).getByText(new RegExp(`${work.title}|${card.title}`)).count(),'Source audit exceeded the current work scope');
    await filter(member).click();
    assert(!await dialog(member).getByRole('option',{name:new RegExp(`${work.title}|${card.title}`)}).count(),'The source filter exceeded the current work scope');

    await open(member,destination);
    await filter(member).click();
    await dialog(member).getByRole('option',{name:`งานหลัก · ${work.title}`,exact:true}).click();
    await panel(member).getByText(`งานหลัก · ${work.title}`,{exact:true}).first().waitFor();
    await updateAccess([]);
    await member.reload();
    await panel(member).getByText('ยังไม่มีประวัติที่ตรงกับตัวกรอง',{exact:true}).waitFor();
    assert(!await dialog(member).getByText(new RegExp(`${work.title}|${card.title}`)).count(),'The saved filter showed an item after access was revoked');
    await dialog(member).getByRole('button',{name:'ปิด',exact:true}).click();
    assert(!await member.getByRole('main').getByText(work.title,{exact:true}).count(),'The board exceeded the current work scope');
  }

  async function verifyProjectWithdrawalRecovery(projectId, projectName) {
    const headers = {Origin:main};
    const invitations = `${main}/api/collaboration/invitations`;
    const assignees = `${main}/api/projects/${projectId}/assignees`;
    const memberId = (await (await member.request.get(`${main}/api/state?view=summary`)).json()).user.id;
    async function grantResponsible() {
      const sent = await page.request.post(invitations,{headers,data:{scopeType:'project',scopeId:projectId,role:'responsible',recipientId:memberId}});
      assert(sent.ok(),'Could not invite member as project responsible');
      const {id} = await sent.json();
      assert(id,'Expected a project responsible invitation id');
      const accepted = await member.request.patch(`${invitations}/${id}`,{headers,data:{action:'accept'}});
      assert(accepted.ok(),'Member could not accept responsible invitation');
      return id;
    }
    const firstGrant = await grantResponsible();
    await member.goto(`${main}/workspace/projects/${projectId}`);
    const people = await openProjectSettingsSection(member,'จัดการคน');
    await people.getByRole('tab',{name:'ผู้รับผิดชอบ',exact:true}).click();
    const responsibleTab = people.getByRole('tabpanel',{name:'ผู้รับผิดชอบ',exact:true});
    const withdrawButton = responsibleTab.getByRole('button',{name:'ถอนตัวจากผู้รับผิดชอบ',exact:true});
    await withdrawButton.click();
    const confirm = member.getByRole('dialog',{name:'ถอนตัวจากผู้รับผิดชอบ?',exact:true});
    await confirm.waitFor();

    // Change the invitation while the withdrawal review confirmation is open.
    assert((await page.request.patch(`${invitations}/${firstGrant}`,{headers,data:{action:'revoke'}})).ok(),'Could not revoke first responsible grant');
    await grantResponsible();
    const [staleResponse] = await Promise.all([
      member.waitForResponse(response=>response.url()===assignees && response.request().method()==='PATCH'),
      confirm.getByRole('button',{name:'ถอนตัว',exact:true}).click(),
    ]);
    assert(staleResponse.status() === 409 && (await staleResponse.json()).code === 'project_role_changed',
      'Stale withdrawal confirmation should fail with project_role_changed');
    await people.getByRole('alert').getByText(/ผู้รับผิดชอบโปรเจกต์เปลี่ยนแล้ว/).waitFor();
    const stillResponsible = (await (await member.request.get(`${main}/api/state?view=summary&projectId=${projectId}`)).json())
      .projects.find(project=>project.id === projectId);
    assert(stillResponsible?.assigneeIds?.includes(memberId),'Stale withdrawal revoked the replacement grant');

    // Simulate losing the response after the server commits the fresh withdrawal.
    await withdrawButton.click();
    await confirm.waitFor();
    const reviews = [];
    let replayedBody;
    const dropFirstReply = async route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      reviews.push(route.request().postDataJSON().review);
      if (reviews.length === 1) {
        const committed = await route.fetch({maxRedirects:0});
        assert(committed.ok(),'Expected initial withdrawal commit to succeed before connection drop');
        await route.abort('connectionreset');
        return;
      }
      const recovered = await route.fetch({maxRedirects:0});
      replayedBody = await recovered.json();
      await route.fulfill({response:recovered,body:JSON.stringify(replayedBody)});
    };
    await member.route(assignees,dropFirstReply);
    try {
      await confirm.getByRole('button',{name:'ถอนตัว',exact:true}).click();
      await member.getByText('ระบบบันทึกการถอนตัวครั้งนี้ไว้แล้ว',{exact:true}).waitFor();
    } finally { await member.unroute(assignees,dropFirstReply); }
    assert(reviews.length === 2 && reviews[0] && reviews[0] === reviews[1] && replayedBody?.replayed === true,
      'Expected withdrawal retry after connection drop to replay with the same review');
    const history = await page.request.get(`${main}/api/projects/${projectId}/audit?entity=membership&action=role`,{maxRedirects:0});
    assert(history.ok(),'Could not read membership audit after withdrawal');
    const withdrawals = (await history.json()).events.filter(event=>event.entityId === memberId && event.after.projectResponsibility === false);
    assert(withdrawals.length === 1,'Expected exactly one project withdrawal audit event after retry');
    if (await people.isVisible()) await people.getByRole('button',{name:'ปิด',exact:true}).click();
  }

  async function verifySharedOverviewTasks(team,projectId,recipient) {
    const shared = `${main}/workspace/shared`;
    const headers = {Origin:main};
    const title = `${subject} standalone share`;
    const description = 'รายละเอียดเฉพาะของงานที่แชร์รายใบ';
    const childTitle = `${subject} standalone child`;
    async function create(data) {
      const response = await page.request.post(`${main}/api/tasks`,{headers,data:{workspaceId:team,...data}});
      assert(response.status() === 201,'Could not create an individual shared task fixture');
      return response.json();
    }
    const task = await create({title,description});
    const child = await create({title:childTitle,parentId:task.id});
    const invitation = await page.request.post(`${main}/api/tasks/${task.id}/shares`,{headers,data:{
      identifier:recipient,role:'view',delivery:'account',
    }});
    assert(invitation.ok(),'Could not send individual account invitation');
    const overview = () => advisor.waitForResponse(response=>{
      const url = new URL(response.url());
      return url.origin === main && url.pathname === '/api/state' && url.searchParams.get('sharedOverview') === '1' && response.ok();
    });
    const opening = overview();
    await advisor.goto(shared);
    const snapshot = await (await opening).json();
    assert(snapshot.sharedProjects.some(project=>project.id === projectId) && snapshot.tasks.length === 0,
      'The shared overview returned cards from projects or pending invitations');
    const pending = advisor.locator('[data-legacy-invites]').getByText(title,{exact:true});
    await pending.waitFor();
    await advisor.locator('[data-legacy-invites]').getByRole('button',{name:'รับคำเชิญ',exact:true}).click();
    await settleNotice(advisor,'รับคำเชิญแล้ว');
    const heading = name => advisor.getByRole('main').getByRole('heading',{name,exact:true});
    await heading(title).waitFor();
    await advisor.locator(`main [data-id="${child.id}"][data-action="open"]`).waitFor();
    assert(new URL(advisor.url()).searchParams.get('board') === task.id,'Accepting the task did not open its board');
    await advisor.reload();
    await heading(title).waitFor();
    const returning = overview();
    await advisor.getByRole('button',{name:'กลับไปรายการงาน',exact:true}).click();
    const returned = await (await returning).json();
    assert(returned.tasks.length === 2 && returned.tasks.some(item=>item.id === child.id && item.parentId === task.id),
      'Returning to the overview lost the individually shared task or loaded another project');
    await heading('งานที่แชร์กับฉัน').waitFor();
    await advisor.getByRole('textbox',{name:'ค้นหางาน',exact:true}).fill(description);
    await advisor.locator(`main [data-shared-task="${task.id}"]`).waitFor();
    assert(await advisor.locator('main [data-shared-task]').count() === 1,'Description search returned the wrong individual results');
    await advisor.goto(`${shared}?task=${child.id}`);
    const direct = advisor.getByRole('dialog',{name:childTitle,exact:true});
    await direct.waitFor();
    const closing = overview();
    await direct.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();
    await closing;
    await heading('งานที่แชร์กับฉัน').waitFor();
  }
  async function verifySharedProjectLoading(team, projectId, projectName, taskId, taskTitle, description, otherProjectId, recipient) {
    const shared = `${main}/workspace/shared`;
    const projectPath = `${shared}/projects/${projectId}`;
    const otherProjectName = `${subject} inbox project`;
    const otherTaskTitle = `${subject} other shared task`;
    const headers = {Origin:main};
    const otherTask = await page.request.post(`${main}/api/tasks`,{headers,data:{
      workspaceId:team,projectId:otherProjectId,title:otherTaskTitle,
    }});
    assert(otherTask.status() === 201,'Could not create a card in the second project');
    const grant = await page.request.post(`${main}/api/projects/${otherProjectId}/shares`,{headers,data:{identifier:recipient,delivery:'link'}});
    assert(grant.ok(),'Could not share the second project');
    const {link} = await grant.json();
    const token = new URLSearchParams(new URL(link,main).hash.slice(1)).get('project-invite');
    assert((await advisor.request.post(`${main}/api/project-shares/accept`,{headers,data:{token}})).ok(),'Could not accept the other project');
    const heading = name => advisor.getByRole('main').getByRole('heading',{name,exact:true});
    const scoped = id => advisor.waitForResponse(response=>{
      const url = new URL(response.url());
      return url.origin === main && url.pathname === '/api/state' && url.searchParams.get('sharedProjectId') === id && response.ok();
    });

    const first = scoped(projectId);
    await advisor.goto(projectPath);
    const snapshotResponse = await first;
    const snapshot = await snapshotResponse.json();
    assert(snapshot.sharedProjects.length === 1 && snapshot.sharedProjects[0].id === projectId
      && snapshot.tasks.some(task=>task.id === taskId) && snapshot.tasks.every(task=>task.projectId === projectId && task.descriptionHtml === undefined),
      'The shared project loaded cards outside its board or sent full task details');
    await heading(projectName).waitFor();
    await verifyWorkspaceTitle(advisor, projectName);
    const downloads = await advisor.evaluate(id => performance.getEntriesByType('resource').filter(entry => {
      const url = new URL(entry.name);
      return url.pathname === '/api/state' && url.searchParams.get('sharedProjectId') === id && entry.transferSize > 0;
    }).length, projectId);
    const cacheControl = await snapshotResponse.headerValue('cache-control');
    assert(downloads === 1 && cacheControl?.includes('private') && cacheControl.includes('no-store'),
      'The initial shared project snapshot must download once and stay out of HTTP caches');
    const search = advisor.getByRole('textbox',{name:'ค้นหางาน',exact:true});
    await search.fill(description);
    const card = advisor.locator(`[data-shared-task="${taskId}"]`);
    await card.waitFor();
    assert(await advisor.locator('[data-shared-task]').count() === 1,'Searching from the description returned the wrong tasks');
    await search.fill('no matching release task');
    await heading('ไม่พบงานที่ค้นหา').waitFor();
    await search.clear();

    await advisor.getByRole('main').getByRole('button',{name:'งานที่แชร์กับฉัน',exact:true}).click();
    const second = scoped(otherProjectId);
    await advisor.getByRole('link',{name:new RegExp(otherProjectName)}).click();
    const otherSnapshot = await (await second).json();
    assert(otherSnapshot.tasks.length === 1 && otherSnapshot.tasks[0].title === otherTaskTitle,'The second project loaded the wrong set of cards');
    await heading(otherProjectName).waitFor();
    assert(!(await card.count()),'A card from the first project remained visible');
    await advisor.goBack();
    await heading('งานที่แชร์กับฉัน').waitFor();
    await advisor.goBack();
    await heading(projectName).waitFor();
    await card.waitFor();
    await advisor.goForward();
    await heading('งานที่แชร์กับฉัน').waitFor();
    await advisor.goForward();
    await heading(otherProjectName).waitFor();

    await advisor.goto(`${main}/workspace/tasks?task=${taskId}`);
    const detail = advisor.getByRole('dialog',{name:taskTitle,exact:true});
    await detail.getByText(description,{exact:true}).waitFor();
    assert(new URL(advisor.url()).pathname === new URL(projectPath).pathname,'The legacy task link did not resolve to the shared project');
    await detail.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();
    await verifySharedOverviewTasks(team,projectId,recipient);
  }
  async function verifyAdvisorInvitation(team, projectId, projectName, originalId, otherProjectId) {
    const email = await register(advisor,'advisor');
    const invitations = `${main}/api/collaboration/invitations`;
    const shared = `${main}/workspace/shared`;
    const project = `${main}/api/projects/${projectId}`;
    const state = async () => (await advisor.request.get(`${main}/api/state?view=summary`)).json();
    const people = await openProjectSettingsSection(member,'จัดการคน');
    await people.getByRole('tab',{name:'เชิญผู้มีส่วนร่วม',exact:true}).click();
    const panel = people.getByRole('tabpanel',{name:'เชิญผู้มีส่วนร่วม',exact:true});
    const recipient = panel.getByRole('combobox',{name:'อีเมลหรือชื่อผู้ใช้',exact:true});
    await recipient.fill(`@qaowner${nonce}`);
    await panel.getByText('ไม่พบบัญชีที่เชิญได้จากผลค้นหา',{exact:true}).waitFor();
    assert(!await panel.getByRole('option',{name:/^Release QA owner(?:\s|$)/}).count(), 'A team member was suggested in the helper search');
    await recipient.fill(email);
    const suggestion = panel.getByRole('option',{name:/^Release QA advisor(?:\s|$)/});
    await suggestion.waitFor();
    const role = panel.getByRole('button',{name:'บทบาท',exact:true});
    const rolePosition = await role.evaluate(button=>button.getBoundingClientRect().top);
    await role.click();
    await panel.getByRole('option',{name:'ที่ปรึกษา',exact:true}).click();
    assert(Math.abs(rolePosition - await role.evaluate(button=>button.getBoundingClientRect().top)) <= 1,
      'The role button shifted after leaving the person search');
    await recipient.click();
    await suggestion.waitFor();
    assert(await suggestion.locator('.avatar').count() === 1, 'The person suggestion had no avatar or initials');
    assert(await people.evaluate(dialog=>dialog.getBoundingClientRect().height <= window.innerHeight * 0.96 + 1),
      'Person suggestions exceeded the modal height limit');
    await recipient.press('Tab');
    assert(await people.evaluate(dialog => dialog.contains(document.activeElement)), 'Tab left the people dialog while suggestions were open');
    await recipient.click();
    await recipient.fill(email);
    await suggestion.waitFor();
    await recipient.press('Enter');
    assert(await panel.locator('input[name="recipientId"]').inputValue(), 'Enter did not select the single visible suggestion');
    assert(await recipient.getAttribute('aria-expanded') === 'false', 'Selecting a person left the suggestions open');
    await panel.locator('[data-person-selection]').waitFor();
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
    await verifySharedProjectLoading(team,projectId,projectName,createdId,task.title,description,otherProjectId,email);
    const guestRole = dialog => dialog.getByRole('button',{name:'บทบาทของ Release QA advisor',exact:true});
    const projectUrl = `${main}/workspace/projects/${projectId}`;
    await Promise.all([page.goto(projectUrl),member.goto(projectUrl)]);
    await Promise.all([page,member].map(async screen => {
      const settings = await openProjectSettingsSection(screen,'จัดการคน');
      await settings.getByRole('tab',{name:'สมาชิกโปรเจกต์',exact:true}).click();
    }));
    const ownerPeople = projectSettings(page);
    const inviteDraft = panel.getByRole('combobox',{name:'อีเมลหรือชื่อผู้ใช้',exact:true});
    const draftAddress = 'unsent-release-qa@example.test';
    const memberTab = people.getByRole('tab',{name:'สมาชิกโปรเจกต์',exact:true});
    const inviteTab = people.getByRole('tab',{name:'เชิญผู้มีส่วนร่วม',exact:true});
    const checkInviteDraft = async () => {
      await inviteTab.click();
      const preserved = await inviteDraft.inputValue() === draftAddress;
      await memberTab.click();
      return preserved;
    };
    const removeOption = people.getByRole('option',{name:'นำออกจากโปรเจกต์',exact:true});
    const removal = member.getByRole('alertdialog',{name:'นำออกจากโปรเจกต์?',exact:true});
    const changedRole = screen => screen.waitForResponse(response=>response.url()===project+'/guests' && response.request().method()==='PATCH');
    await guestRole(people).getByText('ที่ปรึกษา',{exact:true}).waitFor();
    await inviteTab.click();
    await inviteDraft.fill(draftAddress);
    await memberTab.click();
    await guestRole(people).click();
    await removeOption.click();
    await removal.waitFor();

    const promoted = changedRole(page);
    await guestRole(ownerPeople).click();
    await ownerPeople.getByRole('option',{name:'ผู้ช่วย',exact:true}).click();
    assert((await promoted).ok(), 'Team owner could not change the guest role');
    const stale = changedRole(member);
    await removal.getByRole('button',{name:'นำออก',exact:true}).click();
    const conflict = await stale;
    assert(conflict.status() === 409 && (await conflict.json()).code === 'project_role_changed',
      'A stale confirmation removed a guest with a new role');
    await people.getByText('บทบาทเปลี่ยนไปแล้ว กรุณาตรวจรายชื่อล่าสุดก่อนเลือกอีกครั้ง',{exact:true}).waitFor();
    await guestRole(people).getByText('ผู้ช่วย',{exact:true}).waitFor();
    assert(await checkInviteDraft() && (await advisor.request.get(endpoint)).ok(),
      'Role refresh lost the invitation draft or revoked the guest');

    const revoked = changedRole(member);
    await guestRole(people).click();
    await removeOption.click();
    await removal.getByRole('button',{name:'นำออก',exact:true}).click();
    assert((await revoked).ok() && (await advisor.request.get(endpoint)).status() === 404, 'Reviewed removal left the guest task accessible');
    await people.getByText('นำออกแล้ว',{exact:true}).waitFor();
    assert(await checkInviteDraft(), 'Guest removal discarded an unrelated invitation draft');
    await people.getByRole('button',{name:'ปิด',exact:true}).click();
    await ownerPeople.getByRole('button',{name:'ปิด',exact:true}).click();
    await advisor.goto(`${shared}/projects/${projectId}?task=${createdId}`);
    await settleNotice(advisor,'ไม่พบงานนี้ หรือบัญชีนี้ไม่มีสิทธิ์เข้าถึง');
    assert(advisor.url() === shared, 'Revoked advisor link retained a protected project or task');
  }

  try {
    await page.context().clearCookies();
    await page.setViewportSize(desktop);
    await admin.setViewportSize(desktop);
    await admin.goto(office);
    assert(new URL(admin.url()).origin === office, 'Office redirected away from the configured origin');
    if (!staging) {
      await admin.getByRole('textbox',{name:'อีเมล',exact:true}).fill('release-admin@example.test');
      await admin.getByRole('textbox',{name:'รหัสผ่าน',exact:true}).fill('release-office-test-12345');
      await admin.getByRole('button',{name:'เข้าสู่ระบบ',exact:true}).click();
    }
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

    const ownerEmail = await register(page, 'owner');
    await verifyAccountPair(page.request,admin.request,{email:ownerEmail});
    const teamName = `Release QA Team ${nonce}`;
    const teamReply = await page.request.post(main+'/api/workspaces',{headers:{Origin:main},data:{name:teamName,type:'group'}});
    assert(teamReply.status() === 201, 'Could not create isolated team');
    const team = (await teamReply.json()).id;
    const invite = await page.request.post(`${main}/api/workspaces/${team}/invites`,{headers:{Origin:main},data:{}});
    assert(invite.ok(), 'Could not issue a fixture invitation');
    const code = (await invite.json()).token;

    const memberEmail = await register(member, 'member');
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
    assert(!await parent.locator('[data-act="child"], [data-act="add-checklist"]').count(),'Task must not own a checklist or direct child task');
    await parent.locator('[data-act="open-board"]').click();
    await member.locator('.task-board-heading [data-action="create"]').click();
    const createCard = member.getByRole('dialog',{name:'สร้างการ์ด',exact:true});
    const cardTitle = `Release QA Card ${nonce}`;
    await createCard.locator('[name="title"]').fill(cardTitle);
    const cardWrite = member.waitForResponse(response=>response.url()===main+'/api/tasks' && response.request().method()==='POST');
    await createCard.getByRole('button',{name:'สร้างการ์ด',exact:true}).click();
    const cardReply = await cardWrite;
    assert(cardReply.status() === 201, 'Could not save board card');
    const cardId = (await cardReply.json()).id;
    await settleNotice(member,'สร้างการ์ดแล้ว');
    await member.locator(`[data-board-card="${cardId}"] .mt-board-open`).click();
    const cardDetail = member.getByRole('dialog',{name:cardTitle,exact:true});
    await cardDetail.getByRole('button',{name:'เพิ่มงานย่อย',exact:true}).click();
    const child = member.getByRole('dialog',{name:'สร้างงานย่อย',exact:true});
    const childTitle = `Release QA Child ${nonce}`;
    await child.getByRole('textbox',{name:/ชื่องาน/}).fill(childTitle);
    const childWrite = member.waitForResponse(response=>response.url()===main+'/api/tasks' && response.request().method()==='POST');
    await child.getByRole('button',{name:'สร้างงานย่อย',exact:true}).click();
    const childReply = await childWrite;
    assert(childReply.status() === 201, 'Could not save subtask');
    const childId = (await childReply.json()).id;
    await settleNotice(member,'สร้างงานย่อยแล้ว');
    await cardDetail.locator(`.td-checklist-link[data-id="${childId}"]`).waitFor();
    const savedProject = await member.request.get(`${main}/api/state?view=summary&projectId=${projectId}`);
    const projectState = await savedProject.json();
    assert(savedProject.ok() && projectState.tasks.some(task=>task.id === cardId && task.parentId === parentId && task.boardOnly)
      && projectState.tasks.some(task=>task.id === childId && task.parentId === cardId && !task.boardOnly),
      'Subtask was not saved under the card');
    const accountHeader = 'x-meteam-expected-account';
    const memberId = projectState.user.id;
    assert(await parentReply.request().headerValue(accountHeader) === memberId && await childReply.request().headerValue(accountHeader) === memberId,
      'Creating a task or subtask did not bind the request to the open account');
    await cardDetail.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();
    await member.locator('[data-action="back-task-board"]').click();
    const otherProjectId = await verifyBackgroundInbox(team,projectId,projectName,parentId,parentTitle,memberEmail);
    await member.goto(`${main}/workspace/projects/${projectId}`);
    await verifyBoardNavigation(projectId,projectName,parentId,parentTitle,childId,childTitle,cardId,cardTitle);
    await verifyProfile(parentTitle);
    await verifyMemberProfile(team,projectId);

    const [ownerTask, memberTask] = await Promise.all([
      openTask(page,projectId,parentId,parentTitle), openTask(member,projectId,parentId,parentTitle),
    ]);
    const [titleForm, priorityForm] = await Promise.all([editField(ownerTask,'ชื่องาน'),editField(memberTask,'ความสำคัญ')]);
    const renamed = `${parentTitle} renamed`;
    await titleForm.getByRole('textbox',{name:'ชื่องาน',exact:true}).fill(renamed);
    await priorityForm.getByRole('button',{name:'ความสำคัญ',exact:true}).click();
    await member.getByRole('option',{name:'สูง',exact:true}).click();
    const priorityWrite = member.waitForRequest(request => request.method() === 'PATCH' && request.url() === `${main}/api/tasks/${parentId}`);
    await priorityForm.getByRole('button',{name:'บันทึก',exact:true}).click();
    assert(await (await priorityWrite).headerValue(accountHeader) === memberId, 'The task field edit lost the open account');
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
    await verifyAdvisorInvitation(team,projectId,projectName,parentId,otherProjectId);
    await verifyInvitationAfterDisconnect(projectId,projectName);
    await verifyPublicationRecovery(team,projectId,committed,childTitle);
    const {work,card,visibleWork} = await verifySequenceReview(team,projectId);
    await verifyMovedWorkAudit(team,projectId,work,card,visibleWork.title);
    await verifyProjectWithdrawalRecovery(projectId,projectName);

    const openFeedback = () => member.getByRole('button',{name:'ส่งข้อเสนอแนะ',exact:true}).click();
    const reloadFeedback = async () => { await member.reload(); await openFeedback(); };
    await openFeedback();
    const feedbackForm = member.getByRole('dialog',{name:'ส่งข้อเสนอแนะ',exact:true});
    await feedbackForm.getByRole('button',{name:'หมวดข้อเสนอแนะ',exact:true}).click();
    await feedbackForm.getByRole('option',{name:'บั๊ก',exact:true}).click();
    await feedbackForm.getByRole('textbox',{name:'หัวข้อ',exact:true}).fill(subject);
    const feedbackText = 'ข้อเสนอแนะทดสอบจากอิมเมจที่จะปล่อย';
    await feedbackForm.getByRole('textbox',{name:'รายละเอียด',exact:true}).fill(feedbackText);
    await reloadFeedback();
    assert(await feedbackForm.getByRole('textbox',{name:'หัวข้อ',exact:true}).inputValue() === subject
      && await feedbackForm.getByRole('textbox',{name:'รายละเอียด',exact:true}).inputValue() === feedbackText,
    'Reload lost the feedback draft');

    const feedbackEndpoint = main+'/api/feedback';
    const feedbackWrites = [];
    let committedReference;
    const interruptFeedback = async route=>{
      if (route.request().method() !== 'POST') return route.continue();
      feedbackWrites.push(route.request().postDataJSON().submissionId);
      if (feedbackWrites.length === 2) {
        const saved = await route.fetch({maxRedirects:0});
        if (saved.ok()) committedReference = (await saved.json()).id;
      }
      await route.abort('connectionreset');
    };
    await member.route(feedbackEndpoint,interruptFeedback);
    try {
      const uncertain = feedbackForm.getByRole('alert').getByText(/ยังยืนยันผลการส่งไม่ได้/);
      await feedbackForm.getByRole('button',{name:'ส่งข้อเสนอแนะ',exact:true}).click();
      await uncertain.waitFor();
      await reloadFeedback();
      await feedbackForm.getByRole('status').getByText('ยังไม่พบคำขอเดิม ส่งข้อมูลเดิมอีกครั้งได้',{exact:true}).waitFor();
      assert(feedbackWrites.length === 1,'Checking an unconfirmed feedback draft sent it automatically');
      await feedbackForm.getByRole('button',{name:'ส่งข้อมูลเดิมอีกครั้ง',exact:true}).click();
      await uncertain.waitFor();
      await reloadFeedback();
    } finally { await member.unroute(feedbackEndpoint,interruptFeedback); }
    const receipt = member.getByRole('dialog',{name:'ส่งข้อเสนอแนะแล้ว',exact:true});
    const reference = await receipt.getByRole('textbox',{name:'เลขอ้างอิง',exact:true}).inputValue();
    assert(reference === committedReference && feedbackWrites.length === 2 && feedbackWrites[0] && feedbackWrites[0] === feedbackWrites[1],
      'Recovering feedback lost its original request or receipt');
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
    await verifyProjectImportRecovery(memberEmail);
    await page.goto(main+'/workspace/projects/'+projectId);
    await page.getByRole('heading',{name:projectName,exact:true}).waitFor();
    assert(!errors.length,errors.join('\n'));
    return {smtpVerifiedAccounts:3,pairedFixtureAccount:true,joinedTeam:true,createdProject:true,subtaskSaved:true,taskWritesBoundToAccount:true,boardNavigation:true,backgroundInboxIndependent:true,sharedProjectsScoped:true,sharedOverviewScoped:true,differentFieldsPreserved:true,sameFieldDraftPreserved:true,
      profileConflictsReviewed:true,profileBoardReturn:true,memberProfilesDeferred:true,advisorApprovedWithoutTeamMembership:true,advisorPermissionsChecked:true,
      staleGuestRemovalRejected:true,guestRevokedAfterReview:true,
      invitationRecoveredAfterReload:true,duplicateEmailPrevented:true,
      publicationRecoveredAfterReload:true,publicRevisionKeptLink:true,publicationRevoked:true,
      sequenceReviewPreservedDraft:true,movedWorkAuditRespectedAccess:true,staleWithdrawalRejected:true,withdrawalRecoveredAfterDisconnect:true,
      feedbackRecoveredAfterReload:true,projectImportRecoveredAfterSignIn:true,officeMatchedReceipt:true,officeReferenceLookup:true,memberDenied:401,
      skeletonHeight,rowHeight,emptyAndErrorDistinct:true,retainedDuringRefresh:true,viewports:[1366,340],pageErrors:errors.length};
  } finally {
    await advisorContext.close();
    await memberContext.close();
    if (staging) {
      await admin.close();
      await ownerContext.close();
    } else await adminContext.close();
  }
}
