# MeTeam release smoke

ชุดทดสอบนี้ใช้ Docker network และฐาน MongoDB ใหม่สำหรับทดสอบ MeTeam กับ MeTeam Office ร่วมกัน ใช้ PowerShell 7 และรันจากรากของ `me-team` ตัวอย่างเปลี่ยนชื่อแท็กหรือพาธของ Office ได้ตามอิมเมจที่จะตรวจ

## เตรียมอิมเมจและกล่องอีเมลทดสอบ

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
docker run -d --name meteam-gate-office --network $network -p '127.0.0.1:20404:3004' -e "DATABASE_URL=$database" $officeImage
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
docker run -d --name meteam-gate-main --network $network -p '127.0.0.1:20420:20020' -e "DATABASE_URL=$database" -e 'SMTP_URL=smtps://qa-smtp:2465' -e 'SMTP_FROM=release@example.test' -e 'NODE_EXTRA_CA_CERTS=/qa/ca.crt' --mount "type=bind,source=$cert,target=/qa/ca.crt,readonly" $mainImage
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

Browser smoke ยืนยันอีเมลสามบัญชีผ่าน SMTP ทดสอบ เข้าทีม สร้างโปรเจกต์และงานย่อย ตรวจรีโหลดและ Back/Forward บนบอร์ด รวมถึงเปิดลิงก์ในแท็บใหม่และปิดรายละเอียดกลับมาที่บอร์ดเดิม ตรวจการแก้งานพร้อมกันจากสองบัญชี และการเชิญที่ปรึกษาจากจอแคบตั้งแต่ค้นสมาชิก เลือกบทบาท ขออนุมัติ ตอบรับ สร้างงาน ไปจนถึงถอนสิทธิ์ ตรวจว่าขนาดหน้าต่างอยู่ในขอบจอและบัญชีที่ปรึกษาไม่ได้เป็นสมาชิกทีม

ชุดเดียวกันทดสอบส่งข้อเสนอแนะและค้นด้วยเลขอ้างอิงเต็มใน Office ตรวจว่ากรอกรหัสไม่ครบจะไม่พบผล สมาชิกทั่วไปเรียก API ค้นหาไม่ได้ และกล่องข้อเสนอแนะแสดงสถานะโหลด ว่าง ผิดพลาด และคงข้อมูลระหว่างรีเฟรช ส่วน readiness หยุด MongoDB ทดสอบและตรวจ HTTP กับสถานะ Docker ก่อนและหลังกลับมา โดยเทียบเวลาเริ่มและจำนวนการรีสตาร์ตของเว็บทั้งสอง

บันทึก image ID ของอิมเมจที่ตรวจและผลทดสอบคู่กับ revision ต้นทาง เมื่อปล่อยผ่าน ME Resource ให้เก็บ revision ที่รับ traffic รุ่น rollback และผลของ public health gate จาก Live log พร้อมตรวจ URL `/api/health/ready` จากปลายทางอีกครั้ง

## ปิดชุดทดสอบ

```powershell
docker rm -f -v meteam-gate-main meteam-gate-office meteam-gate-mail meteam-gate-mongo
docker network rm $network
Remove-Item -LiteralPath (Join-Path $certDir 'smtp.key'), (Join-Path $certDir 'smtp.crt')
Remove-Item -LiteralPath $certDir
```
