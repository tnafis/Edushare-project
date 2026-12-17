# EduShare — Node.js + MySQL (XAMPP) ভার্সন

এই প্রজেক্টে আগের MongoDB এর বদলে **MySQL (XAMPP)** ব্যবহার করা হয়েছে। ফ্রন্টএন্ড (HTML/CSS/JS) আগের মতোই আছে।

```
ব্রাউজার (public/index.html + js/app.js)
      ↓  /api/v1/...
Node.js + Express সার্ভার (server/server.js)
      ↓  mysql2
MySQL — XAMPP (ডাটাবেস: edushare, ১৫টি টেবিল)
```

> গুরুত্বপূর্ণ: ওয়েবসাইট চালায় **Node.js**। XAMPP থেকে শুধু **MySQL** (আর ডাটা দেখতে phpMyAdmin) লাগে।
> প্রজেক্ট `htdocs` ফোল্ডারে রাখার দরকার নেই।

---

## ১. যা যা ইনস্টল থাকতে হবে

| জিনিস | কেন | লিংক |
|---|---|---|
| XAMPP | MySQL ও phpMyAdmin | https://www.apachefriends.org |
| Node.js 18 বা নতুন (LTS) | সার্ভার চালাতে | https://nodejs.org |
| VS Code (ঐচ্ছিক) | কোড দেখতে/টার্মিনালের জন্য | https://code.visualstudio.com |

## ২. ধাপে ধাপে চালানো

**ধাপ ১ — XAMPP তে MySQL চালু করুন**
XAMPP Control Panel খুলে **MySQL** এর পাশে **Start** চাপুন (সবুজ হবে)।
phpMyAdmin দেখতে চাইলে **Apache** ও Start করুন।

**ধাপ ২ — জিপ Extract করে ফোল্ডারটা VS Code এ খুলুন**
(যেকোনো জায়গায় রাখতে পারেন, যেমন Desktop বা D drive)

**ধাপ ৩ — `.env` ফাইল দেখে নিন** (প্রজেক্টের সবচেয়ে উপরের ফোল্ডারে)
XAMPP এর ডিফল্ট সেটিং আগেই বসানো আছে:
```
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=root
DB_PASSWORD=
DB_NAME=edushare
```
আপনি XAMPP তে root এর পাসওয়ার্ড দিয়ে থাকলে `DB_PASSWORD=` এর পরে সেটা লিখুন।
অ্যাডমিনের ইমেইল ও পাসওয়ার্ড (`ADMIN_EMAIL`, `ADMIN_PASSWORD`) এই ফাইলেই আছে। চালুর আগে নিজের পছন্দমতো বদলে নিন।

**ধাপ ৪ — টার্মিনালে (VS Code: Terminal → New Terminal)**
```bash
npm install
npm start
```
সফল হলে এটা দেখাবে:
```
✅ MySQL connected — database "edushare" ready
👤 Admin account created: admin@edushare.local
🚀 EduShare running at http://localhost:2000
```
সার্ভার প্রথমবার চালুর সময় **নিজেই `edushare` ডাটাবেস ও ১৫টি টেবিল বানিয়ে নেয়**। আলাদা কিছু করতে হয় না।

**ধাপ ৫ — ব্রাউজারে খুলুন:** `http://localhost:2000`
(Live Server বা ফাইল ডাবল-ক্লিক করে খুলবেন না। তাহলে সেভ কাজ করবে না।)

**ধাপ ৬ — অ্যাডমিন দিয়ে লগইন:** `.env` এর `ADMIN_EMAIL` / `ADMIN_PASSWORD`।
সাধারণ স্টুডেন্ট অ্যাকাউন্ট `Create account` থেকে খুলতে হবে।

## ৩. phpMyAdmin এ ডাটা দেখা

1. ব্রাউজারে `http://localhost/phpmyadmin` খুলুন (Apache চালু থাকতে হবে)।
2. বামে **edushare** ডাটাবেসে ক্লিক করুন।
3. কোনো টেবিলে (যেমন `users`) ক্লিক করে **Browse** চাপলে সব ডাটা দেখা যাবে।

### ডাটাবেস নিজে হাতে ইমপোর্ট করতে চাইলে (ঐচ্ছিক)
phpMyAdmin → **Import** → Choose File → `database/edushare.sql` → **Go**।

## ৪. টেবিল ও ফর্মের সম্পর্ক

| ওয়েবসাইটে যা করেন | কোন টেবিলে সেভ হয় |
|---|---|
| অ্যাকাউন্ট খোলা / প্রোফাইল এডিট | `users` |
| নোট আপলোড (ফাইল `uploads/` এ) | `notes`, `contributions` |
| লার্নিং সেশন তৈরি / জয়েন | `learning_sessions`, `session_participants` |
| প্রশ্ন করা / উত্তর দেওয়া | `questions`, `answers` |
| হেল্প রিকোয়েস্ট | `help_requests` |
| স্টাডি পার্টনার রিকোয়েস্ট | `partner_requests`, `conversations`, `conversation_participants` |
| চ্যাট মেসেজ | `messages` |
| লার্নিং গোল | `learning_goals` |
| নোটিফিকেশন | `notifications` |
| রিপোর্ট | `reports` |
| পয়েন্ট ও ভেরিফিকেশন | `contributions`, `users.points` |

## ৫. মনে রাখার বিষয় (নোট কেন দেখা যায় না?)

আপলোড করা নোট প্রথমে **pending** থাকে। Notes পেজে শুধু **approved** নোট দেখায়।
অ্যাডমিন দিয়ে লগইন → সাইডবারে **Admin Panel** → Pending notes → **Approve** করলে নোট দেখা যাবে এবং আপলোডকারী **+১০ পয়েন্ট** পাবে।

## ৬. সমস্যা হলে

| টার্মিনালে যা দেখাচ্ছে | কী করবেন |
|---|---|
| `MySQL এ কানেক্ট করা যাচ্ছে না` | XAMPP এ MySQL **Start** করুন। Start না হলে নিচের "৩৩০৬ পোর্ট" দেখুন |
| `MySQL ইউজার/পাসওয়ার্ড ভুল` | `.env` এর `DB_USER` / `DB_PASSWORD` ঠিক করুন |
| `পোর্ট 2000 আগে থেকেই ব্যবহার হচ্ছে` | আগের টার্মিনালে `Ctrl + C` দিন, বা `.env` এ `PORT=2001` দিন (তখন `localhost:2001` খুলবেন) |
| `'npm' is not recognized` | Node.js ইনস্টল করে VS Code বন্ধ করে আবার খুলুন |
| `JWT_SECRET নেই` | `.env` ফাইলটা নেই বা ভুল জায়গায়। `.env.example` কপি করে `.env` নাম দিন |
| লগইন হয় কিন্তু সব খালি/এরর | পেজ `localhost:2000` দিয়ে খুলেছেন কিনা দেখুন |

**৩৩০৬ পোর্ট সমস্যা:** আপনার পিসিতে আলাদা MySQL ইনস্টল থাকলে XAMPP এর MySQL চালু হয় না। সেক্ষেত্রে XAMPP এর MySQL → Config → `my.ini` এ `port=3307` করে `.env` এ `DB_PORT=3307` দিন।

কোনো এরর আসলে টার্মিনালের লেখা হুবহু কপি করে আমাকে পাঠান।

## ৭. MongoDB থেকে কী কী বদলেছে

- `mongoose` / MongoDB সরিয়ে `mysql2` + MySQL। পুরো `server/server.js` SQL এ নতুন করে লেখা, সব API আগের মতোই।
- নতুন ফাইল: `server/db.js` (সংযোগ ও অটো টেবিল তৈরি), `database/edushare.sql` (ডাটাবেস স্কিমা)।
- ফ্রন্টএন্ড ফাইলগুলো `public/` ফোল্ডারে গেছে। এতে `server.js`, `package.json` ইত্যাদি ব্রাউজার থেকে খুলে দেখা যায় না (আগে যেত)।
- আগের কোডের বাগ ঠিক হয়েছে: Study Partners পেজ লোড না হওয়া, একই কন্ট্রিবিউশনে দুইবার পয়েন্ট পাওয়া, গোল তৈরিতে অন্যের `userId` বসানো যাওয়া।
- নতুন নিরাপত্তা: লগইন/রেজিস্টার রেট-লিমিট, নোটের ফাইল URL যাচাই, অ্যাডমিন নিজের অ্যাকাউন্ট সাসপেন্ড করতে পারে না, সব সময় UTC তে সময় সংরক্ষণ।

## ৮. সত্যিকারের ওয়েবসাইট হিসেবে চালু করার আগে

এটা শেখা ও প্রজেক্ট জমার জন্য ঠিক আছে। অনলাইনে দিলে অবশ্যই: `.env` এর `JWT_SECRET` ও `ADMIN_PASSWORD` শক্তিশালী করুন, MySQL এ `root` এর বদলে আলাদা ইউজার ও পাসওয়ার্ড দিন, HTTPS ব্যবহার করুন, আর `uploads/` ফোল্ডারের বদলে ক্লাউড স্টোরেজ ভাবুন। **`.env` ফাইল কাউকে পাঠাবেন না।**


---

## 🔑 Forgot Password (OTP)

লগইন পেজে **Forgot password?** চাপুন → ইমেইল দিন → ৬ সংখ্যার OTP আসবে → OTP ও নতুন পাসওয়ার্ড দিন।

- OTP ১০ মিনিট পর্যন্ত বৈধ, সর্বোচ্চ ৫ বার ভুল দেওয়া যায়, নতুন OTP চাইতে ১ মিনিট অপেক্ষা করতে হয়।
- **নতুন প্যাকেজ:** আগে একবার `npm install` চালান (nodemailer যোগ হয়েছে)।
- **ইমেইল পাঠাতে** `.env` এ `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` দিন (Gmail হলে App Password)।
- SMTP খালি থাকলে OTP সার্ভারের **টার্মিনালে** দেখাবে — লোকাল টেস্টের জন্য সুবিধাজনক।
