# อัปโหลดรูปสาธารณะผ่าน ME Resource

ผู้ใช้เลือกไฟล์และดูตัวอย่างในเว็บ เมื่อกดบันทึก backend ของแอปตรวจสิทธิ์ ส่งรูปไปยัง ME Resource แล้วบันทึกลิงก์ที่ได้รับลงฐานข้อมูล รูปเก็บอยู่บน Cloudflare Images และผู้ที่มีลิงก์ CDN เปิดดูได้

## 1. ฟอร์มเลือกรูป

- เมื่อเปิดหน้าแก้ไข ให้อ่านรูปที่บันทึกไว้มาแสดงเป็น **รูปปัจจุบัน**
- เมื่อเลือกไฟล์ ให้สร้างตัวอย่างด้วย `URL.createObjectURL(file)` และแสดงเป็น **ตัวอย่างรูปที่เลือก** ผู้ใช้เปลี่ยนใจหรือปิดฟอร์มได้ก่อนบันทึก คืนหน่วยความจำด้วย `URL.revokeObjectURL()` เมื่อเปลี่ยนไฟล์หรือปิดฟอร์ม
- ตรวจชนิดและขนาดในฟอร์มเพื่อให้ผู้ใช้แก้ได้ทันที แล้วตรวจซ้ำจากเนื้อไฟล์ที่ backend รองรับ JPEG, PNG, WebP และ GIF สำหรับ MeTeam ไฟล์ต้นทางมีขนาดสูงสุด 20 MiB และ backend เตรียมรูปด้านสั้นต่ำกว่า 1080 พิกเซลให้ผ่านขั้นต่ำของ Resource ทั้งสองด้าน โดยรักษาสัดส่วน บริการปลายทางอาจกำหนดขนาดไฟล์ต่ำกว่าแอป
- ส่งไฟล์ไปยัง backend ของแอปด้วยเซสชันผู้ใช้ ระหว่างบันทึกให้ป้องกันการกดซ้ำ และเก็บรูปปัจจุบันไว้หากอัปโหลดล้มเหลว

## 2. คำขอจาก backend ถึง ME Resource

`POST https://resource.me-prompt-technology.com/api/v1/files/upload`

| ตำแหน่ง | ชื่อ | ค่าที่ใช้ |
| --- | --- | --- |
| Header | `x-api-key` | API key ฝั่งเซิร์ฟเวอร์ของโปรเจกต์ที่มีสิทธิ์ `FILE_UPLOAD` |
| Header | `x-project-code` | รหัสโปรเจกต์ของคีย์ |
| Multipart field | `projectCode` | รหัสเดียวกับใน header |
| Multipart field | `modelName` | โมดูลเจ้าของรูป เช่น `SiteBranding`, `Project` หรือ `TaskComment` |
| Multipart field | `recordId` | รหัสอ้างอิงที่ backend กำหนดให้รายการหรือรูปรุ่นนี้ |
| Multipart field | `fieldName` | ช่องรูป เช่น `logo` หรือ `image` |
| Multipart field | `visibility` | `PUBLIC` เพื่อเลือก Cloudflare Images |
| Multipart file | `file` | ไฟล์รูปที่ผ่านการตรวจ พร้อมชื่อไฟล์และนามสกุลตรงกับเนื้อหา |

ตัวอย่างสำหรับ Node.js 24 สมมติว่า backend ตรวจสิทธิ์ผู้ใช้กับรายการและเตรียม `file` กับ `recordId` แล้ว

```js
const form = new FormData();
form.set('projectCode', process.env.ME_DB_PROJECT_CODE);
form.set('modelName', 'SiteBranding');
form.set('recordId', recordId);
form.set('fieldName', 'logo');
form.set('visibility', 'PUBLIC');
form.set('file', file, file.name);

const response = await fetch('https://resource.me-prompt-technology.com/api/v1/files/upload', {
  method: 'POST',
  headers: {
    'x-api-key': process.env.ME_DB_API_KEY,
    'x-project-code': process.env.ME_DB_PROJECT_CODE,
  },
  body: form,
  redirect: 'error',
  signal: AbortSignal.timeout(90_000),
});
const payload = await response.json();
if (response.status !== 201) {
  throw new Error(payload.error?.code || 'RESOURCE_UPLOAD_FAILED');
}
const stored = payload.file;
const deliveryOrigin = new URL(process.env.ME_IMAGE_DELIVERY_ORIGIN || 'https://imagedelivery.net').origin;
const url = new URL(stored.url);
if (stored.visibility !== 'PUBLIC' || stored.storageProvider !== 'CLOUDFLARE_IMAGES' ||
    !/^[a-f0-9]{24}$/i.test(stored.id) || url.protocol !== 'https:' ||
    url.username || url.password || url.origin !== deliveryOrigin ||
    stored.mimeType !== file.type || stored.size !== file.size) {
  throw new Error('RESOURCE_IMAGE_RESPONSE_INVALID');
}
const reference = { resourceId: stored.id, publicUrl: url.href };
```

ให้ `fetch` กำหนด multipart boundary เอง เก็บ API key ใน environment ของ backend หากต้องการให้ Resource คืน Cloudflare Image ID โดยตรง ให้เพิ่ม header `x-resource-image-response: id` แล้วอ่าน `file.imageId` แทน `file.url` รูปแบบนี้ต้องมี delivery base ของบัญชี Cloudflare เพื่อประกอบ URL

## 3. บันทึก แสดง และเปลี่ยนรูป

1. บันทึก `resourceId` สำหรับจัดการไฟล์ใน ME Resource และ `publicUrl` สำหรับแสดงรูป ใช้ `imageId` เพิ่มหากต้องเรียกหลาย variant ของ Cloudflare
2. เมื่อเปลี่ยนรูปให้อัปโหลดรูปใหม่ก่อน แล้วสลับ reference ในฐานข้อมูล หากมีผู้แก้พร้อมกันให้ตรวจรุ่นหรือใช้ transaction หากยังยืนยันผลการบันทึกไม่ได้ ให้ตรวจว่าไฟล์ใหม่ถูกผูกแล้วหรือยังก่อนลบ
3. หลังสลับสำเร็จจึงขอลบไฟล์เก่าด้วย `DELETE /api/v1/files/{resourceId}` พร้อม headers ของโปรเจกต์และสิทธิ์ `FILE_DELETE` ตรวจ `data.status` ว่าเป็น `DELETED` หากลบไม่สำเร็จให้เก็บรหัสไว้ลองใหม่
4. ใน MeTeam หลังบ้านเป็นผู้แก้รายการ `site_branding / logo` ทั้งสองเว็บอ่านรายการเดียวกันจาก MongoDB ผ่าน `GET /api/branding/logo` เพื่อแสดงโลโก้ปัจจุบัน อนุญาต delivery origin ใน `img-src` ของทั้งสองเว็บ

## 4. ตรวจเมื่ออัปโหลดไม่ผ่าน

| อาการ | จุดที่ตรวจ |
| --- | --- |
| `PRIVATE_STORAGE_NOT_CONFIGURED` | ตรวจ multipart **ที่ backend ส่งออกจริง** ว่า `visibility=PUBLIC` และเซิร์ฟเวอร์กำลังรันโค้ดรุ่นใหม่ |
| HTTP 401 / 403 | ตรวจ API key, รหัสโปรเจกต์, สิทธิ์ และ IP ขาออกที่ Resource อนุญาต |
| HTTP 413 / 415 / 422 | ตรวจขนาดไฟล์ เนื้อไฟล์ นามสกุล และขนาดภาพหลังเตรียม |
| อัปโหลดสำเร็จแต่เว็บไม่แสดง | ตรวจ reference ที่บันทึก, URL ของ CDN, Content Security Policy และทดสอบโหลดรูปในเบราว์เซอร์ |
| หมดเวลาหรือได้ผลลัพธ์ไม่ชัดเจน | เก็บ request ID เมื่อมี และตรวจรายการใน ME Resource ก่อนส่งซ้ำ |

ทดสอบด้วยรูปเล็กหนึ่งรูปและรูปที่ขนาดถึงขั้นต่ำ ลองสร้าง แก้ไข ยกเลิก และเลือกไฟล์ผิดชนิด สำหรับโลโก้ให้เปิดหน้าบ้านและหลังบ้านหลังบันทึกเพื่อตรวจว่าทั้งคู่แสดงรูปรุ่นเดียวกัน
