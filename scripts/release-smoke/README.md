# MeTeam release smoke

ชุดทดสอบนี้ใช้ Docker network และฐาน MongoDB ใหม่สำหรับทดสอบ MeTeam กับ MeTeam Office ร่วมกัน ใช้ PowerShell 7 และรันจากรากของ `me-team` ตัวอย่างเปลี่ยนชื่อแท็กหรือพาธของ Office ได้ตามอิมเมจที่จะตรวจ

## รันในเครื่องด้วยคำสั่งเดียว

สร้างอิมเมจของ MeTeam และ Office ไว้ใน Docker เครื่องเดียวกับที่รันสคริปต์ ใช้ PowerShell 7, Node.js และ Chrome แล้วส่งชื่ออิมเมจที่จะตรวจ

```powershell
./scripts/release-smoke/local.ps1 -MeTeamImage 'meteam-release-gate:main-20261211' -OfficeImage 'meteam-release-gate:office-20261211'
```

ตัวรันรายงาน image ID ใช้พอร์ต loopback 20420, 20404 และ 20425 เปิดฐาน MongoDB และกล่อง SMTP ทดสอบแยก สร้างบัญชี Office และรัน browser smoke กับ readiness เมื่อจบหรือเมื่อเกิดข้อผิดพลาด สคริปต์จะปิดเบราว์เซอร์และลบเฉพาะคอนเทนเนอร์ ฐานข้อมูล เครือข่าย และใบรับรองทดสอบของรอบนั้น

## จัดชุดทดสอบด้วยตนเอง

```powershell
$mainImage = 'meteam-release-gate:main-20261211'
$officeImage = 'meteam-release-gate:office-20261211'
docker build -t $mainImage .
docker build -t $officeImage E:/project/me-team-b
$network = 'meteam-gate-20261211'
$mailFixture = (Resolve-Path './scripts/release-smoke/mailbox.mjs').Path
$certDir = Join-Path $env:TEMP ('meteam-smoke-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $certDir | Out-Null
docker network create $network
docker run --rm --network none --mount "type=bind,source=$certDir,target=/qa" --entrypoint openssl $officeImage req -x509 -newkey rsa:2048 -nodes -keyout /qa/smtp.key -out /qa/smtp.crt -days 1 -subj /CN=qa-smtp -addext subjectAltName=DNS:qa-smtp
docker run -d --name meteam-gate-mail --network $network --network-alias qa-smtp -p '127.0.0.1:20425:8025' --no-healthcheck --mount "type=bind,source=$certDir,target=/qa,readonly" --mount "type=bind,source=$mailFixture,target=/app/qa-mailbox.mjs,readonly" --entrypoint node $mainImage /app/qa-mailbox.mjs
$database = 'mongodb://mongo:27017/meteam_release_fixture?replicaSet=rs0&serverSelectionTimeoutMS=5500'
docker run -d --name meteam-gate-office --network $network -p '127.0.0.1:20404:3004' -e "DATABASE_URL=$database" -e 'ME_TEAM_APP_BASE_URL=http://127.0.0.1:20420' $officeImage
```

พอ Office เปิดพอร์ต ให้ตรวจช่วงที่ฐานยังไม่พร้อมด้วย `Invoke-WebRequest http://127.0.0.1:20404/api/health/ready -SkipHttpErrorCheck` แล้วดูสถานะ `503` จากนั้นเริ่ม MongoDB และรอให้ ping ได้ก่อนเรียก `rs.initiate`

```powershell
docker run -d --name meteam-gate-mongo --network $network --network-alias mongo mongo:8 --replSet rs0 --bind_ip_all
docker exec meteam-gate-mongo mongosh --quiet --eval 'db.adminCommand({ping:1}).ok'
docker exec meteam-gate-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'mongo:27017'}]}).ok"
docker exec meteam-gate-mongo mongosh --quiet --eval 'db.hello().isWritablePrimary'
```

เมื่อ `isWritablePrimary` เป็น `true` ให้เริ่ม MeTeam และสร้างบัญชี Office ในฐานทดสอบ กล่องอีเมลรับเฉพาะผู้รับ `example.test` ใบรับรองนี้มีผลกับคอนเทนเนอร์ทดสอบเท่านั้น

```powershell
$cert = Join-Path $certDir 'smtp.crt'
docker run -d --name meteam-gate-main --network $network -p '127.0.0.1:20420:20020' -e "DATABASE_URL=$database" -e 'APP_BASE_URL=http://127.0.0.1:20420' -e 'SMTP_URL=smtps://qa-smtp:2465' -e 'SMTP_FROM=release@example.test' -e 'NODE_EXTRA_CA_CERTS=/qa/ca.crt' --mount "type=bind,source=$cert,target=/qa/ca.crt,readonly" $mainImage
docker exec -e 'ME_ADMIN_PASSWORD=release-office-test-12345' meteam-gate-office node server/admin-setup.ts create release-admin@example.test 'Release QA Admin'
```

## รัน smoke และ readiness

ใช้ฐานทดสอบใหม่ทุกครั้งเพื่อให้การตรวจกล่องข้อเสนอแนะว่างใช้ข้อมูลจริง เริ่ม browser smoke หลัง `/api/health/ready` ของสองเว็บตอบ `200`

```powershell
npx.cmd --package @playwright/cli playwright-cli -s=meteam-release open http://127.0.0.1:20420/register --browser=chrome
npx.cmd --package @playwright/cli playwright-cli -s=meteam-release run-code --filename scripts/release-smoke/browser.js
npx.cmd --package @playwright/cli playwright-cli -s=meteam-release close
./scripts/release-smoke/readiness.ps1
```

Browser smoke ยืนยันอีเมลสามบัญชีผ่าน SMTP ทดสอบ เข้าทีม สร้างโปรเจกต์และงานย่อย ตรวจรีโหลดและ Back/Forward บนบอร์ด รวมถึงเปิดลิงก์ในแท็บใหม่และปิดรายละเอียดกลับมาที่บอร์ดเดิม ทดสอบแก้งานพร้อมกันจากสองบัญชีและแก้โปรไฟล์จากสองแท็บ ตรวจว่าการแก้คนละช่องและร่างส่วนอื่นยังอยู่หลังจัดการข้อมูลที่ชนกัน และกลับบอร์ดเดิมได้หลังรีโหลดหน้าโปรไฟล์

เส้นทางที่ปรึกษาทดสอบบนจอแคบตั้งแต่ค้นสมาชิก เลือกบทบาท ขออนุมัติ ตอบรับ และสร้างงาน ตรวจว่าหน้าต่างอยู่ในขอบจอและที่ปรึกษาไม่ถูกเพิ่มเข้าทีม ให้เจ้าของทีมเปลี่ยนบทบาทขณะผู้สร้างโปรเจกต์เปิดหน้าต่างยืนยันการนำออก แล้วตรวจว่าต้องทบทวนบทบาทล่าสุดก่อนถอนสิทธิ์และยังเก็บร่างคำเชิญไว้

กล่อง SMTP ทดสอบรับข้อความแรกของผู้รับ `qa-lost-ack-…@example.test` แล้วตัดการเชื่อมต่อก่อนตอบรับ ชุดตรวจจำลองให้คำตอบ HTTP ครั้งแรกหายไปด้วย จากนั้นรีเฟรชและส่งฟอร์มเดิมเพื่อดูว่าคืนคำเชิญเดิม มีสถานะรอยืนยัน และ SMTP ยังรับเพียงฉบับเดียว การกดกลับจากหน้าต่างยืนยันไม่ส่งเมล ส่วนกดยืนยันส่งใหม่เพิ่มหนึ่งฉบับ

ช่วงทดสอบเผยแพร่ใช้โปรเจกต์และงานที่ชุดตรวจสร้างขึ้นเท่านั้น ตรวจร่างหลังรีโหลด ตัดการเชื่อมต่อก่อนส่งถึงเซิร์ฟเวอร์และหลังบันทึกแล้วทั้งตอนส่งคำขอและตอนอนุมัติ ตรวจว่าการเปิดใหม่อ่านสถานะอย่างเดียวและการกดส่งข้อมูลเดิมใช้รหัสเดิม ผู้เยี่ยมชมที่ไม่ล็อกอินอ่านได้เฉพาะงานที่เลือก ลิงก์เดิมแสดงฉบับที่อนุมัติอยู่ระหว่างรอฉบับแก้และตอบ 404 หลังเพิกถอน ประวัติและแจ้งเตือนต้องเกิดครั้งเดียวตามแต่ละการเปลี่ยนแปลง

ช่วงทดสอบลำดับงานเปิดฟอร์มค้างไว้แล้วเปลี่ยนรูปแบบโปรเจกต์ เพิ่มเงื่อนไขจากอีกหน้าต่าง และลบงานที่กำลังเลือก ตรวจว่าดูข้อมูลล่าสุดได้ในฟอร์มเดิม คงร่างส่วนที่ยังใช้ได้ และเริ่มบันทึกเมื่อผู้ใช้กดบันทึก หลังย้ายงานที่ชุดตรวจสร้างไปอีกโปรเจกต์ ตรวจว่าเจ้าของทีมยังเห็นประวัติต้นทาง สมาชิกเห็นเฉพาะเหตุการณ์และตัวกรองตามสิทธิ์ และเปิดลิงก์ตัวกรองเดิมหลังถอนสิทธิ์แล้วไม่พบรายการ

ช่วงตรวจการลบใช้ทีมและโปรเจกต์ที่ชุดตรวจสร้างขึ้นพร้อมบัญชีสองบัญชี ตรวจคำยืนยันลบโปรเจกต์เมื่องานเพิ่มและเมื่อสลับงานโดยจำนวนเท่าเดิม ทบทวนแล้วลบและตรวจว่างานไปอยู่ในรายการรวม ตรวจการกู้การ์ดพร้อมงานย่อยหลังย้ายเข้าถังขยะจากบอร์ดและหน้ารายละเอียด ตรวจการลบคอลัมน์หลังเพิ่มการ์ดหรือเปลี่ยนชื่อปลายทาง และตรวจว่าร่างชื่อคอลัมน์ยังอยู่เมื่อเปลี่ยนชื่อพร้อมกันจากสองบัญชี

ช่วงข้อเสนอแนะตรวจว่าร่างกลับมาหลังรีโหลด ตัดคำขอก่อนส่งถึงเซิร์ฟเวอร์และตัดคำตอบหลังบันทึก การเปิดฟอร์มตรวจผลอย่างเดียว และการส่งซ้ำด้วยข้อมูลเดิมใช้รหัสเดิม Office ค้นด้วยเลขอ้างอิงที่กู้ได้แล้วพบรายการเดียว กรอกรหัสไม่ครบจะไม่พบผล สมาชิกทั่วไปเรียก API ค้นหาไม่ได้ กล่องข้อเสนอแนะแสดงสถานะโหลด ว่าง ผิดพลาด และคงข้อมูลระหว่างรีเฟรช ส่วน readiness หยุด MongoDB ทดสอบและตรวจ HTTP กับสถานะ Docker ก่อนและหลังกลับมา โดยเทียบเวลาเริ่มและจำนวนการรีสตาร์ตของเว็บทั้งสอง

บันทึก image ID ของอิมเมจที่ตรวจและผลทดสอบคู่กับ revision ต้นทาง เมื่อปล่อยผ่าน ME Resource ให้เก็บ revision ที่รับ traffic รุ่น rollback และผลของ public health gate จาก Live log พร้อมตรวจ URL `/api/health/ready` จากปลายทางอีกครั้ง

## รันกับ staging

กำหนด `ME_TEAM_APP_BASE_URL` ของ Office ให้ตรงกับ URL ของ MeTeam staging เพื่อให้คิวคัดแยกเปิดการ์ดในฐานเดียวกัน

สร้าง MeTeam และ Office ที่ใช้ MongoDB ชุดเดียวกันสำหรับรอบทดสอบ โดยแยกข้อมูลและบัญชีผู้ดูแลจาก production ใช้ฐานที่กล่องข้อเสนอแนะยังว่าง เพราะ smoke สร้างบัญชี ทีม งาน คำเชิญ และข้อเสนอแนะทดสอบ เปิด `/api/health/ready` ให้เข้าถึงได้ทั้งสองเว็บและบันทึก revision ที่ใช้งานอยู่ก่อนเริ่ม

ให้ SMTP ของ MeTeam staging ส่งเข้ากล่อง `mailbox.mjs` ที่รับเฉพาะ `example.test` กำหนด `APP_BASE_URL` เป็น URL ของ MeTeam staging ใช้ URI ของ SMTP ภายใน staging และใบรับรองที่คอนเทนเนอร์เชื่อถือได้ เปิดพอร์ตอ่านรหัสและนับอีเมล `8025` ผ่าน tunnel ส่วนตัวมาที่ `127.0.0.1:20425` บนเครื่องที่รัน Playwright เก็บพอร์ตนี้ไว้ภายใน เพราะใช้ส่งรหัสยืนยันบัญชีทดสอบให้ browser smoke

เปิด Chrome เซสชันทดสอบและเข้าสู่ระบบด้วยบัญชีผู้ดูแลของ Office staging ให้เรียบร้อย จากนั้นรันจากรากของ `me-team` โดยใช้ URL ที่จัดสรรจริงและคงเซสชันเดิมไว้

```powershell
$mainStaging = 'https://me-team-staging.example.test'
$officeStaging = 'https://me-team-office-staging.example.test'
npx.cmd --package @playwright/cli playwright-cli -s=meteam-staging open $officeStaging --browser=chrome --headed
# ลงชื่อเข้าใช้ Office staging ในเบราว์เซอร์ก่อนรัน smoke
./scripts/release-smoke/staging.ps1 -MeTeamUrl $mainStaging -OfficeUrl $officeStaging -CheckOnly
./scripts/release-smoke/staging.ps1 -MeTeamUrl $mainStaging -OfficeUrl $officeStaging
npx.cmd --package @playwright/cli playwright-cli -s=meteam-staging close
```

`-CheckOnly` ใช้ GET ตรวจ URL และ readiness ของทั้งสองเว็บ เซสชัน Office กล่องข้อเสนอแนะว่าง และกล่อง SMTP ทดสอบ โดยคงแท็บและเซสชันที่เปิดไว้ หากมีบัญชี MeTeam สำหรับทดสอบที่ยืนยันอีเมล `@example.test` แล้ว ให้ลงชื่อเข้าใช้บัญชีนี้ในเซสชัน Playwright เดียวกัน กลับมาเลือกแท็บ Office แล้วส่ง `-FixtureAccountId` พร้อม UUID ของบัญชี ตัวรันจะอ่านบัญชีที่ลงชื่อเข้าใช้จาก MeTeam และเทียบกับระเบียนบัญชีเดียวกันใน Office ก่อนสร้างข้อมูล

การรัน smoke เต็มจะตรวจว่า Office อ่านบัญชีทดสอบที่เพิ่งสมัครผ่าน MeTeam ได้ก่อนสร้างทีม โปรเจกต์ หรือข้อเสนอแนะ ใช้ HTTPS สำหรับเว็บ staging หรือ HTTP ผ่าน loopback tunnel สคริปต์ `readiness.ps1` สำหรับการหยุดฐานข้อมูลใช้เฉพาะชุด Docker ที่สร้างด้านบน บน staging ให้ยืนยันผล probe จาก ME Resource และจาก URL ของรุ่นที่กำลังรับทราฟฟิก

## ปิดชุดทดสอบที่จัดด้วยตนเอง

```powershell
docker rm -f -v meteam-gate-main meteam-gate-office meteam-gate-mail meteam-gate-mongo
docker network rm $network
Remove-Item -LiteralPath (Join-Path $certDir 'smtp.key'), (Join-Path $certDir 'smtp.crt')
Remove-Item -LiteralPath $certDir
```
