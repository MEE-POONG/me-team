import { AnnotationMode, getDocument, GlobalWorkerOptions, type RenderTask } from 'pdfjs-dist';
import { contentSkeleton, icon } from './ui';

export async function renderPdfPreview(blob: Blob, body: HTMLElement, tools: HTMLElement, signal: AbortSignal, unavailable: string) {
  GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const data = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  const loading = getDocument({ data, useWasm: false, enableXfa: false, maxImageSize: 20_000_000 });
  let drawing: RenderTask | undefined;
  signal.addEventListener('abort', () => {
    drawing?.cancel();
    void loading.destroy().catch(() => {});
  }, { once: true });

  const pdf = await loading.promise;
  signal.throwIfAborted();
  tools.innerHTML = `<button type="button" class="td-icon-btn" aria-label="หน้าก่อนหน้า">${icon('chevron-left', 18)}</button>
    <span role="status" class="td-preview-page"></span>
    <button type="button" class="td-icon-btn" aria-label="หน้าถัดไป">${icon('chevron-right', 18)}</button>`;
  const [previous, next] = tools.querySelectorAll('button');
  const pageLabel = tools.querySelector('span');
  let pageNumber = 1;

  async function show(number: number) {
    previous.disabled = next.disabled = true;
    pageLabel.textContent = `หน้า ${number} / ${pdf.numPages}`;
    body.innerHTML = contentSkeleton('กำลังเปิดหน้า PDF…', 'detail');
    try {
      const page = await pdf.getPage(number);
      signal.throwIfAborted();
      const source = page.getViewport({ scale: 1 });
      const style = getComputedStyle(body);
      const width = body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const cssScale = Math.max(1, width) / source.width;
      const scale = Math.min(cssScale * Math.min(devicePixelRatio || 1, 2), Math.sqrt(4_000_000 / (source.width * source.height)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.className = 'td-preview-canvas';
      canvas.setAttribute('aria-label', `PDF หน้า ${number}`);
      canvas.setAttribute('role', 'img');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      drawing = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE });
      await drawing.promise;
      signal.throwIfAborted();
      body.replaceChildren(canvas);
      body.scrollTop = 0;
    } catch {
      if (!signal.aborted) body.textContent = unavailable;
    } finally {
      drawing = undefined;
      pageNumber = number;
      previous.disabled = number <= 1;
      next.disabled = number >= pdf.numPages;
    }
  }

  previous.addEventListener('click', () => void show(pageNumber - 1));
  next.addEventListener('click', () => void show(pageNumber + 1));
  await show(1);
}
