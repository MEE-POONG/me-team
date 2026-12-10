type Confirmation = {
  title: string;
  confirmLabel: string;
  destructive?: boolean;
};

type Notice = {
  title: string;
  message: string;
  onClose?: () => void;
  confirmation?: Confirmation;
  resolve?: (confirmed: boolean) => void;
};

const queue: Notice[] = [];
let active: HTMLDialogElement | null = null;

function openNextNotice() {
  if (active) return;
  const notice = queue.shift();
  if (!notice) return;

  const dialog = document.createElement('dialog');
  active = dialog;
  dialog.className = 'app-dialog notice-dialog';
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'notice-title');
  dialog.setAttribute('aria-describedby', 'notice-message');
  dialog.innerHTML = `<header class="dialog-head"><h2 id="notice-title"></h2></header>
    <div class="dialog-body">
      <p id="notice-message"></p>
      <form method="dialog" class="form-footer">
        ${notice.confirmation ? '<button class="secondary" value="cancel" autofocus>ยกเลิก</button>' : ''}
        <button class="${notice.confirmation?.destructive ? 'danger-btn' : 'primary'}" value="confirm" ${notice.confirmation ? '' : 'autofocus'}></button>
      </form>
    </div>`;
  dialog.querySelector('#notice-title').textContent = notice.title;
  dialog.querySelector('#notice-message').textContent = notice.message;
  dialog.querySelector('[value="confirm"]').textContent = notice.confirmation?.confirmLabel ?? 'ตกลง';
  dialog.addEventListener('close', () => {
    dialog.remove();
    active = null;
    notice.onClose?.();
    notice.resolve?.(dialog.returnValue === 'confirm');
    queueMicrotask(openNextNotice);
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

export function showNotice(message: string, title = 'แจ้งเตือน', onClose?: () => void) {
  if (!message) return;
  queue.push({ message, title, onClose });
  queueMicrotask(openNextNotice);
}

export function confirmAction(message: string, confirmation: Confirmation): Promise<boolean> {
  return new Promise(resolve => {
    queue.push({ message, title: confirmation.title, confirmation, resolve });
    queueMicrotask(openNextNotice);
  });
}

export function clearNotices() {
  for (const notice of queue.splice(0)) notice.resolve?.(false);
  active?.close('cancel');
}
