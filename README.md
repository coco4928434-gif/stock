# StockFlow TH — โปรแกรมจัดการสต๊อกของใช้ (Portable Desktop App)

โปรแกรมจัดการสต๊อกสินค้าและของใช้สำหรับ Windows (Tauri v2 + React + TypeScript + Tailwind CSS + Rust/SQLite) ออกแบบให้ใช้งานง่าย พกพา/ย้ายเครื่องได้ 100% ด้วยไฟล์ `.exe` เดี่ยว และฐานข้อมูล SQLite (`stockflow.db`) ที่วางข้างไฟล์โปรแกรม

---

## ความสามารถหลัก (7 เมนู)

1. **1. รายการของ (Items)**
   - เพิ่ม / แก้ไข / ลบ รายการของใช้ (สูงสุด **1,000 รายการ** ที่ใช้งานอยู่)
   - กำหนด **รหัสสินค้า** (หรือให้ระบบสร้างอัตโนมัติ `ITM-001`), **หน่วยนับ** (เลือกจากรายการหรือพิมพ์เอง), **เกณฑ์แจ้งเตือนใกล้หมด** (ค่าเริ่มต้น `5`)
   - อัปโหลดรูปภาพ `.jpg`, `.png`, `.webp`, `.bmp`, `.gif` ระบบจะ **ย่อขนาดไม่เกิน 500×500 px** และแปลงเป็น `.jpg` เก็บใน SQLite อัตโนมัติ
   - ป้องกันการลบสินค้าที่ยังมีจำนวนคงเหลือ `> 0`
2. **2. รับของเข้า (Stock In)** และ **3. ตัดของ (Stock Out)**
   - เลือกของใช้จาก **Card Grid + ช่องค้นหา Real-time** (ค้นหาจากรหัส ชื่อ หรือรายละเอียด)
   - ใส่ **หมายเหตุ / อ้างอิง** ได้
   - มีหน้าต่างทวนซ้ำยืนยันก่อนตัดของ และป้องกันสต็อกติดลบ
   - ลงเวลาอ้างอิงจาก NTP (`time.windows.com`) พร้อม Fallback เป็นเวลาเครื่องอัตโนมัติเมื่อออฟไลน์
3. **4. คลังของใช้ (Stock)**
   - แสดงรายการของใช้พร้อมรูปภาพและยอดคงเหลือ **หน้าละ 5 รายการ**
   - ค้นหา, กรอง **เฉพาะของใกล้หมด**, พิมพ์รายงาน A4 และส่งออก Excel (`.xlsx`)
4. **5. บัญชีผู้ใช้ (Users — เฉพาะ Admin)**
   - เพิ่มบัญชีผู้ใช้, กำหนดสิทธิ์ `admin` / `user`, อัปโหลด/เปลี่ยนรูปโปรไฟล์, รีเซ็ตรหัสผ่าน, ลบบัญชี
   - ป้องกันไม่ให้ Admin ลดสิทธิ์หรือลบบัญชีตัวเอง และป้องกันไม่ให้ระบบไม่เหลือ Admin
5. **6. บันทึกประวัติ (Activity Log — เฉพาะ Admin)**
   - บันทึกทุกการกระทำสูงสุด **9,999,999 รายการ** (Rolling Log FIFO)
   - ค้นหา, กรองตามประเภท, กรองตามช่วงวันที่ในหน้าตัวอย่าง A4, พิมพ์รายงาน และส่งออกเป็นไฟล์ Excel (`.xlsx`)
6. **7. สำรอง / กู้คืนข้อมูล (Backup / Restore — เฉพาะ Admin)**
   - สำรองและกู้คืนได้ทั้งแบบ **ไฟล์ฐานข้อมูล `.db` โดยตรง** และแบบ **ชุดข้อมูล `.json`**
   - แจ้งเตือนบนหน้าหลักเมื่อยังไม่มีการสำรองข้อมูลเกิน 7 วัน
7. **การปรับแต่งส่วนบุคคล (แถบซ้ายล่าง)**
   - ปรับขนาดตัวอักษร **3 ระดับ (`ก` / `ก+` / `ก++` หรือ `A` / `A+` / `A++`)**
   - สลับธีม **สว่าง (Light) / มืด (Dark)**
   - สลับภาษา **ไทย / อังกฤษ (TH / EN)**

---

## คู่มือการเปิดใช้งานครั้งแรก (Initial Setup)

### 1. การติดตั้งและเปิดโปรแกรม (สำหรับผู้ใช้งานทั่วไป)
1. นำไฟล์ `stockflow-th.exe` (จาก `src-tauri/target/release/stockflow-th.exe`) ไปวางในโฟลเดอร์ที่ต้องการ (เช่น `D:\StockFlowTH\`)
2. ดับเบิลคลิกเปิด `stockflow-th.exe`
3. **เปิดครั้งแรก:** ระบบจะสร้างไฟล์ฐานข้อมูล `stockflow.db` ในโฟลเดอร์เดียวกัน และแสดงหน้า **ตั้งค่า Admin คนแรก**:
   - กรอก `Username` (หลีกเลี่ยงชื่อ `administrator` ซึ่งเป็นบัญชีระบบ)
   - กรอก `Password` และยืนยันรหัสผ่าน
   - กด **บันทึกและเริ่มใช้งานโปรแกรม**
4. **บัญชีระบบฉุกเฉิน (`administrator`):** ระบบจะสร้างบัญชี `administrator` (รหัสผ่านเริ่มต้น `administrator`, สิทธิ์ `admin`, ถูกล็อกถาวร) ไว้คู่กันเพื่อใช้กู้คืนสิทธิ์กรณีลืมรหัส Admin หลัก
5. **การเข้าใช้งานครั้งถัดไป:** ทุกครั้งที่เปิดโปรแกรมจะบังคับเข้าสู่ระบบด้วย `Username` และ `Password` ก่อนเข้าหน้าหลัก
   - สิทธิ์ `admin`: ใช้ได้ครบทั้ง 7 เมนู
   - สิทธิ์ `user`: ใช้ได้เฉพาะเมนู 1, 2, 3, 4 (เมนู 5, 6, 7 จะถูกล็อก)

### 2. วิธีย้ายเครื่อง (Portable)
- **วิธีที่ 1 (ก๊อปปี้โฟลเดอร์):** ปิดโปรแกรมให้เรียบร้อย แล้วก๊อปปี้ทั้งโฟลเดอร์ที่มี `stockflow-th.exe` และ `stockflow.db` ไปวางที่เครื่องใหม่แล้วเปิดใช้งานได้ทันที
- **วิธีที่ 2 (ผ่านเมนู 7):** เข้าเมนู `7. สำรอง / กู้คืนข้อมูล` กด **บันทึกไฟล์ `.db`** หรือ **สำรองข้อมูลทั้งหมด (JSON)** แล้วนำไปกู้คืนบนเครื่องใหม่

---

## คู่มือสำหรับนักพัฒนา (Build & Test)

### สิ่งที่ต้องมีบน Windows
- **Node.js** (v20+) และ `npm`
- **Rust** (`rustup`, `cargo`, `rustc`)
- **Visual Studio 2022 Build Tools** (Desktop development with C++ / `Microsoft.VisualStudio.Workload.VCTools`)
- **Microsoft Edge WebView2** (มีมาใน Windows 10/11 แล้ว)

### คำสั่งพัฒนาและทดสอบ (PowerShell)
```powershell
# 1. ติดตั้ง Dependencies ฝั่ง Frontend
npm.cmd install

# 2. รันโหมดพัฒนา (เปิดหน้าต่าง Desktop พร้อม Hot Reload)
npm.cmd run tauri dev

# 3. Build และทดสอบฝั่ง Frontend (TypeScript + Vite + Vitest)
npm.cmd run build
npm.cmd test

# 4. ทดสอบฝั่ง Rust Backend
cargo test --manifest-path src-tauri\Cargo.toml

# 5. สร้างไฟล์ .exe แบบ Portable (ไม่ต้องสร้างตัวติดตั้ง)
.\node_modules\.bin\tauri.cmd build --no-bundle
# ไฟล์ผลลัพธ์จะอยู่ที่: src-tauri\target\release\stockflow-th.exe
```

---

## คู่มือ Git: การ Initialize, Commit และ Push ขึ้น GitHub

หากเริ่มต้นโปรเจกต์ใหม่ในโฟลเดอร์ที่ยังไม่มี `.git` ให้ทำตามขั้นตอนนี้ (ใน Windows PowerShell หาก `git` ไม่อยู่ใน PATH ให้ใช้ `"C:\Program Files\Git\cmd\git.exe"`):

### 1. ตั้งค่าโปรเจกต์ Git ครั้งแรก (Git Init)
```powershell
$git = "C:\Program Files\Git\cmd\git.exe"

# สร้าง Repository และตั้งชื่อ Branch หลักเป็น main
& $git init -b main

# ตั้งชื่อและอีเมลผู้ทำ Commit (ใส่ใน Repo นี้หรือใช้ --global)
& $git config user.name "your-github-username"
& $git config user.email "your-email@example.com"

# เชื่อมต่อ Remote Repository บน GitHub
& $git remote add origin https://github.com/coco4928434-gif/stock.git
```
> **หมายเหตุ:** โปรเจกต์นี้มีไฟล์ `.gitignore` อยู่แล้ว เพื่อกันไม่ให้อัปโหลดโฟลเดอร์ขนาดใหญ่หรือไฟล์ฐานข้อมูลส่วนตัว (`node_modules/`, `dist/`, `src-tauri/target/`, `*.db`) ขึ้น GitHub

### 2. ขั้นตอน Commit เมื่อแก้ไขโค้ด
```powershell
$git = "C:\Program Files\Git\cmd\git.exe"

# ตรวจสอบไฟล์ที่มีการเปลี่ยนแปลง
& $git status

# เพิ่มไฟล์ทั้งหมดที่ต้องการบันทึก
& $git add .

# บันทึก Commit พร้อมข้อความอธิบาย
& $git commit -m "คำอธิบายสิ่งที่แก้ไข เช่น feat: add feature X"
```

### 3. ขั้นตอน Push ขึ้น GitHub
```powershell
$git = "C:\Program Files\Git\cmd\git.exe"

# Push ครั้งแรก (ผูก branch main กับ origin/main)
& $git push -u origin main

# Push ครั้งถัดๆ ไปหลังจาก commit
& $git push
```
> **การยืนยันตัวตน GitHub:** หากขึ้นหน้าต่าง **Sign in to GitHub** จาก Git Credential Manager ให้กด **Sign in with your browser** และอนุญาตสิทธิ์ตามหน้าจอ หรือใช้ Personal Access Token (PAT) แทนรหัสผ่านเมื่อระบบถามครับ
