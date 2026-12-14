import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defaultTheme, normalizeThemeAccent, normalizeThemeCustomization, themeChoice, type Theme } from '../shared/theme.ts';
import { currentUser, digest, sessionToken } from './accounts.ts';
import type { ImageService } from './comment-files.ts';
import { cleanupAfterCommit, cleanupQueuedImages, queueCleanup, sendImage } from './entity-images.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { readImageForm, readJson } from './request.ts';
import type { UploadedImage } from './resource.ts';
import { ApiError } from './task-validation.ts';

function parseTheme(input: Record<string, unknown>, previous?: Theme['custom']): Theme {
  const accent = normalizeThemeAccent(input.accent);
  const mode = themeChoice('mode', input.mode);
  const backdrop = themeChoice('backdrop', input.backdrop);
  const font = themeChoice('font', input.font);
  const cards = themeChoice('cards', input.cards);
  const fit = themeChoice('fit', input.fit);
  const custom = Object.hasOwn(input, 'custom') ? normalizeThemeCustomization(input.custom) : previous ?? {};
  if (!accent || !mode || !backdrop || !font || !cards || !fit || !custom) throw new ApiError(400, 'กรุณาตรวจสอบค่าธีมที่เลือก');
  return { accent, mode, backdrop, font, cards, fit, ...(Object.keys(custom).length ? { custom } : {}) };
}

function settingsChanged() {
  return new ApiError(409, 'ธีมถูกแก้ไขจากหน้าต่างอื่น กรุณาเปิดหน้าปรับแต่งธีมใหม่');
}

export async function saveTheme(store: Store, req: IncomingMessage, service: ImageService) {
  const user = await currentUser(store, req);
  if (!user) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
  const multipart = /^multipart\/form-data\b/i.test(req.headers['content-type'] ?? '');
  if (multipart && user.demo) throw new ApiError(403, 'เข้าสู่ระบบด้วยบัญชีจริงเพื่ออัปโหลดรูปพื้นหลัง');
  let image: File | undefined;
  let input: Record<string, unknown>;
  if (multipart) {
    const { image: selected, form } = await readImageForm(req, 4096);
    let decoded: unknown;
    try { decoded = JSON.parse(String(form.get('theme') ?? '')); }
    catch { throw new ApiError(400, 'อ่านข้อมูลธีมไม่ได้'); }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new ApiError(400, 'รูปแบบข้อมูลธีมไม่ถูกต้อง');
    image = selected;
    input = decoded as Record<string, unknown>;
  } else input = await readJson(req, 4096);

  const theme = parseTheme(input, user.theme.custom);
  if ((input.version ?? null) !== user.themeVersion) throw settingsChanged();
  const removeImage = input.removeImage === true;
  if (removeImage && image) throw new ApiError(400, 'กรุณาเลือกระหว่างเปลี่ยนรูปกับลบรูปพื้นหลัง');
  if (theme.backdrop === 'photo' && !image && (removeImage || !user.themeImageUrl)) {
    throw new ApiError(400, 'กรุณาเลือกรูปพื้นหลัง');
  }
  if (image && theme.backdrop !== 'photo') throw new ApiError(400, 'เลือกพื้นหลังแบบรูปของฉันก่อนอัปโหลด');

  const revision = randomUUID();
  const replacement = image ? await service.uploadImage(image, revision, 'UserTheme', 'background') : undefined;
  let previous: UploadedImage | undefined;
  try {
    await atomic(store, async tx => {
      const options = { session: tx.session };
      const present = await rows(tx, 'users').findOne({ _id: user.id, themeRevision: user.themeVersion }, options);
      if (!present) throw settingsChanged();
      const session = await rows(tx, 'sessions').updateOne({
        _id: digest(sessionToken(req)), userId: user.id, expiresAt: { $gt: Date.now() },
      }, { $set: { lastThemeChange: revision } }, options);
      if (!session.matchedCount) throw new ApiError(401, 'กรุณาเข้าสู่ระบบอีกครั้ง');
      const { mode, ...appearance } = theme;
      const accent = theme.accent === 'green' || theme.accent === 'blue' ? theme.accent : user.accent ?? defaultTheme.accent;
      const settings = { accent, mode, theme: appearance, themeRevision: revision };
      await rows(tx, 'users').updateOne({ _id: user.id }, {
        $set: replacement ? { ...settings, themeImage: replacement, themeImageRevision: revision } : settings,
        ...(removeImage ? { $unset: { themeImage: '', themeImageRevision: '' } } : {}),
      }, options);
      previous = replacement || removeImage ? present.themeImage : undefined;
      if (previous) await queueCleanup(tx, previous.resourceId);
    });
  } catch (error) {
    if (error.hasErrorLabel?.('UnknownTransactionCommitResult')) {
      const committed = await rows(store, 'users').findOne({ _id: user.id, themeRevision: revision }, {
        projection: { _id: 1 }, readConcern: { level: 'majority' },
      });
      if (!committed) throw error;
    } else {
      if (replacement) await cleanupQueuedImages(store, service, [replacement.resourceId]);
      throw error;
    }
  }
  if (replacement || removeImage) await cleanupAfterCommit(store, service, previous);
  return { theme, version: revision, themeImageUrl: replacement ? '/api/theme/image/' + revision : removeImage ? undefined : user.themeImageUrl };
}

export async function loadThemeImage(store: Store, req: IncomingMessage, res: ServerResponse, revision: string, service: ImageService) {
  const image = await atomic(store, async tx => {
    const user = await currentUser(tx, req);
    if (!user) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
    const row = await rows(tx, 'users').findOne({ _id: user.id, themeImageRevision: revision }, {
      session: tx.session, projection: { themeImage: 1 },
    });
    return row?.themeImage;
  });
  await sendImage(res, service, image);
}
