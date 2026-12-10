import type { Project } from './types';
import { api, ApiError, esc, icon, contentSkeleton, loadingPopup, setLoadingNotice } from './ui';
import { showNotice } from './notice';

type Connection = { id: string; name: string; createdAt: string; expiresAt: string };
type ConnectionList = { endpoint: string; connections: Connection[] };
type CreatedConnection = { connection: Connection; token: string };

const expiresFormat = new Intl.DateTimeFormat('th-TH', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok',
});

export function openMcpConnections(project: Pick<Project, 'id' | 'name'>): () => void {
  const apiPath = `/api/projects/${encodeURIComponent(project.id)}/mcp-tokens`;
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog mcp-connections-dialog';
  dialog.setAttribute('aria-labelledby', 'mcp-connections-title');
  dialog.innerHTML = `<header class="dialog-head"><h2 id="mcp-connections-title">เชื่อม AI</h2>
    <button type="button" class="icon-btn" aria-label="ปิด" data-close autofocus>${icon('x', 18)}</button></header>
    <div class="dialog-body">
      <p class="share-task-title">${esc(project.name)}</p>
      <p class="form-help">AI อ่านชื่อโปรเจกต์ ชื่องาน สถานะ ความสำคัญ และวันครบกำหนดของงานในโปรเจกต์นี้ได้ โทเค็นมีอายุ 30 วัน</p>
      <button type="button" class="secondary" data-retry hidden>โหลดการเชื่อมต่ออีกครั้ง</button>
      <div data-loading hidden>${contentSkeleton('กำลังโหลดการเชื่อมต่อ…', 'form')}</div>
      <div data-controls hidden>
        <label class="field">URL ของ MCP<input data-endpoint readonly spellcheck="false"></label>
        <button type="button" class="secondary" data-copy-endpoint>${icon('copy', 16)}คัดลอก URL</button>
        <details class="mcp-codex-setup"><summary>วิธีตั้งค่า Codex</summary>
          <p class="form-help">เพิ่มการตั้งค่าด้านล่างในไฟล์ <code>config.toml</code> ของ Codex แล้วกำหนดค่าตัวแปรสภาพแวดล้อม <code>METEAM_MCP_TOKEN</code> เป็นโทเค็นที่สร้าง จากนั้นเปิด Codex ใหม่ด้วยตัวแปรนี้</p>
          <pre data-config></pre>
        </details>
        <form data-create>
          <label class="field">ชื่อการเชื่อมต่อ<input name="name" placeholder="เช่น Codex เครื่องทำงาน" maxlength="80" required autocomplete="off"></label>
          <button type="submit" class="primary">${icon('key-round', 16)}สร้างโทเค็น</button>
        </form>
        <section class="share-created" data-created hidden>
          <label class="field">โทเค็นใหม่<input data-token readonly spellcheck="false" autocomplete="off" aria-describedby="mcp-token-help"></label>
          <button type="button" class="secondary" data-copy-token>${icon('copy', 16)}คัดลอกโทเค็น</button>
          <p class="form-help" id="mcp-token-help">คัดลอกก่อนปิดหน้าต่าง โทเค็นจะแสดงเฉพาะตอนสร้าง</p>
        </section>
        <section class="share-access"><h3>การเชื่อมต่อของคุณ</h3><div data-list></div></section>
      </div>
      <p class="form-help" data-status role="status"></p>
    </div>${loadingPopup()}`;

  const closeButton = dialog.querySelector<HTMLButtonElement>('[data-close]');
  const retry = dialog.querySelector<HTMLButtonElement>('[data-retry]');
  const loading = dialog.querySelector<HTMLElement>('[data-loading]');
  const controls = dialog.querySelector<HTMLElement>('[data-controls]');
  const form = dialog.querySelector<HTMLFormElement>('[data-create]');
  const name = form.elements.namedItem('name') as HTMLInputElement;
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const status = dialog.querySelector<HTMLElement>('[data-status]');
  const endpoint = dialog.querySelector<HTMLInputElement>('[data-endpoint]');
  const created = dialog.querySelector<HTMLElement>('[data-created]');
  const token = dialog.querySelector<HTMLInputElement>('[data-token]');
  const copyToken = dialog.querySelector<HTMLButtonElement>('[data-copy-token]');
  const list = dialog.querySelector<HTMLElement>('[data-list]');
  let connections: Connection[] = [];
  let createdId: string | undefined;
  let busy = false;
  let mutating = false;

  function clearToken() {
    token.value = '';
    created.hidden = true;
    createdId = undefined;
  }

  function close() {
    clearToken();
    if (dialog.open) dialog.close();
    dialog.remove();
  }

  function renderList() {
    list.innerHTML = connections.length ? `<ul class="share-people">${connections.map(connection =>
      `<li><div class="row-text"><b>${esc(connection.name)}</b>
      <small>หมดอายุ ${esc(expiresFormat.format(new Date(connection.expiresAt)))}</small></div>
      <button type="button" class="text-btn danger" data-revoke="${esc(connection.id)}" aria-label="เพิกถอน ${esc(connection.name)}">เพิกถอน</button></li>`
    ).join('')}</ul>` : '<p class="form-help">ยังไม่มีการเชื่อมต่อ</p>';
  }

  async function perform(message: string, operation: () => Promise<string | void>, isMutation = false) {
    if (busy) return;
    busy = true;
    mutating = isMutation;
    controls.setAttribute('aria-busy', 'true');
    submit.disabled = retry.disabled = closeButton.disabled = isMutation;
    status.textContent = '';
    if (isMutation) setLoadingNotice(dialog, message);
    else loading.hidden = false;
    let notice: string | void;
    try {
      notice = await operation();
    } catch (error) {
      if (!dialog.open) return;
      notice = error instanceof ApiError ? error.message : 'เชื่อมต่อ MeTeam ไม่สำเร็จ กรุณาลองอีกครั้ง';
      retry.hidden = !controls.hidden;
    } finally {
      busy = mutating = false;
      submit.disabled = retry.disabled = closeButton.disabled = false;
      controls.removeAttribute('aria-busy');
      loading.hidden = true;
      setLoadingNotice(dialog);
      if (dialog.open && !dialog.contains(document.activeElement)) {
        const next = !retry.hidden ? retry : controls.hidden ? closeButton : name;
        next.focus({ preventScroll: true });
      }
    }
    if (dialog.open && notice) showNotice(notice);
  }

  function load() {
    void perform('กำลังโหลดการเชื่อมต่อ…', async () => {
      retry.disabled = true;
      const response = await api<ConnectionList>(apiPath);
      if (!dialog.open) return;
      endpoint.value = response.endpoint;
      dialog.querySelector('[data-config]').textContent = `[mcp_servers.meteam]\nurl = ${JSON.stringify(response.endpoint)}\nbearer_token_env_var = "METEAM_MCP_TOKEN"`;
      connections = response.connections;
      renderList();
      controls.hidden = false;
      if (document.activeElement === retry) name.focus({ preventScroll: true });
      retry.hidden = true;
    });
  }

  async function copy(field: HTMLInputElement, label: string) {
    status.textContent = '';
    try {
      await navigator.clipboard.writeText(field.value);
      if (dialog.open) showNotice(`คัดลอก${label}แล้ว`);
    } catch {
      if (!dialog.open) return;
      field.focus();
      field.select();
      status.textContent = `เลือก${label}ไว้แล้ว ใช้คำสั่งคัดลอกของอุปกรณ์`;
    }
  }

  closeButton.addEventListener('click', close);
  dialog.addEventListener('close', close, { once: true });
  dialog.addEventListener('cancel', event => { if (mutating) event.preventDefault(); });
  retry.addEventListener('click', load);
  dialog.querySelector('[data-copy-endpoint]').addEventListener('click', () => { void copy(endpoint, ' URL'); });
  copyToken.addEventListener('click', () => { void copy(token, 'โทเค็น'); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const label = name.value.trim();
    if (!label) {
      name.focus();
      showNotice('กรุณาระบุชื่อการเชื่อมต่อ');
      return;
    }
    void perform('กำลังสร้างโทเค็น…', async () => {
      const result = await api<CreatedConnection>(apiPath, 'POST', { name: label });
      if (!dialog.open) return;
      createdId = result.connection.id;
      connections = [result.connection, ...connections];
      token.value = result.token;
      created.hidden = false;
      form.reset();
      renderList();
      copyToken.focus();
      return 'สร้างโทเค็นแล้ว';
    }, true);
  });
  list.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-revoke]');
    const id = button?.dataset.revoke;
    if (!id || busy) return;
    void perform('กำลังเพิกถอนโทเค็น…', async () => {
      await api(`${apiPath}/${encodeURIComponent(id)}`, 'DELETE');
      if (!dialog.open) return;
      if (createdId === id) clearToken();
      connections = connections.filter(connection => connection.id !== id);
      renderList();
      return 'เพิกถอนโทเค็นแล้ว';
    }, true);
  });

  document.body.append(dialog);
  dialog.showModal();
  load();
  return close;
}
