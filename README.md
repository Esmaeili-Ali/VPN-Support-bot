<div align="center">

# 🪷 Lotus Bot

**A Persian Telegram shop and support bot, run entirely from inside Telegram.**

Customers buy subscription links and talk to support. You manage everything from a panel in the same chat.

![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933?logo=nodedotjs&logoColor=white)
![grammY](https://img.shields.io/badge/grammY-1.48-0098EA?logo=telegram&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-built--in-003B57?logo=sqlite&logoColor=white)
![Language](https://img.shields.io/badge/Bot_language-Persian-orange)
![Educational](https://img.shields.io/badge/Use-educational_only-red)

[What it can do](#-what-it-can-do) · [How buying works](#-how-buying-works) · [Get started](#-get-started) · [How to use it](#-how-to-use-it) · [Backup](#-backup-and-restore) · [Disclaimer](#%EF%B8%8F-disclaimer)

</div>

---

## ✨ What it can do

### For customers

| | |
|---|---|
| 🛒 **Buy** | Pick a service and a plan, pay by card, send a photo of the receipt |
| 🔗 **Instant delivery** | The link arrives in the chat as soon as the payment is approved |
| 💬 **Support** | Write to the team with text, photos, videos, voice or files |
| 📚 **Tutorials** | Step-by-step guides for Android, iPhone and Windows |
| 👤 **Account** | Last purchase, discount and invite link in one place |
| 🎁 **Invite friends** | A personal invite link, counted after a friend's first purchase |

### For you and your team

| | |
|---|---|
| 🧾 **Receipts** | Approve or reject with one tap. The first decision counts |
| 📦 **Stock** | Add links in bulk. The same link can never be sold twice |
| 🏷️ **Discounts** | Promotions with start and end dates, or a personal discount for one customer |
| 🎧 **Support desk** | One person answers each conversation, with full history and reminders |
| 📣 **Broadcasts** | Message everyone, with a preview first and progress while it sends |
| 📊 **Reports** | Daily and weekly numbers, plus warnings when stock runs low |
| 👥 **Team** | Owner and admin roles, each with their own permissions |
| 🛡️ **Safety** | Spam protection, a log of important changes and daily backups |

---

## 🔄 How buying works

```mermaid
flowchart TD
    A[Customer picks a plan] --> B[Bot shows the price, card number and a tracking number]
    B --> C{Receipt photo within 30 minutes?}
    C -- No --> D[Order expires]
    C -- Yes --> E[Owner and admins get the receipt]
    E --> F{Approved?}
    F -- No --> G[Customer sees the reason and can order again]
    F -- Yes --> H[Bot sends one unused link to the customer]
```

---

## 🚀 Get started

### You need

- [Node.js](https://nodejs.org) 24 or newer
- A bot token from [@BotFather](https://t.me/BotFather)
- Your numeric Telegram ID. Bots like [@userinfobot](https://t.me/userinfobot) can show it

There is no server or database to set up. Everything is saved in one file on your computer.

### 1. Download and install

```sh
git clone https://github.com/Esmaeili-Ali/VPN-Support-bot.git
cd VPN-Support-bot
npm install
```

### 2. Add your settings

```sh
cp .env.example .env
```

Open `.env` and fill in the three lines:

| Setting | What to write | Example |
|---|---|---|
| `BOT_TOKEN` | The token from @BotFather | `123456:ABC-DEF...` |
| `OWNER_ID` | Your numeric Telegram ID | `123456789` |
| `SALESMAN_LEVELS` | Three reward levels for inviting friends, as `invites:discount`, lowest first | `1:1,2:2,3:3` |

> [!WARNING]
> Never share your `.env` file. Anyone with the token controls your bot.

### 3. Start

```sh
npm start
```

When you see `Bot @yourbot is running`, open your bot in Telegram and send `/start`.

> [!NOTE]
> The bot works only while this program is running and your computer is online.

---

## 📖 How to use it

### First steps as the owner

Send `/start`, then open **پنل مدیریت** (management panel):

1. **کارت بانکی**: set the card customers pay to. Nobody can buy before this.
2. **سرویس‌ها و پلن‌ها**: check the plans and prices, then open a plan and add links, one per line.
3. **آموزش‌ها**: add a guide for each app. New guides stay hidden until you show them.
4. **مدیران**: add admins by their Telegram ID. They must have started the bot once.

A plan without links is shown in red as out of stock.

### The panel

| Button | What it does |
|---|---|
| رسیدهای در انتظار | Receipts waiting for a decision |
| پشتیبانی | Support conversations: waiting, taken and closed |
| سرویس‌ها و پلن‌ها | Services, plans, prices and links |
| مشتریان | Find a customer, see their history, ban them or give them a link |
| آموزش‌ها | App guides |
| پیام همگانی | Send a message to everyone |
| تخفیف‌ها | Promotions |
| کارت بانکی | The card customers pay to |
| مدیران، فروشندگان 👑 | Admins and invite reward levels |
| هشدارهای موجودی 👑 | Mute stock warnings for today |
| تغییر متن خوش آمدگویی 👑 | Change the welcome message |

👑 = owner only

### Answering support messages

Press **پاسخ می‌دهم** to take a conversation, then **reply** to any of its messages. The customer gets your answer from the bot, without your name.

### Commands

| Command | Who | What it does |
|---|---|---|
| `/start` | Everyone | Show the menu |
| `/help` | Everyone | Show the commands you can use |
| `/cancel` | Team | Stop what you were entering |
| `/stats` | Team | Today's numbers |
| `/user <id>` | Team | Open a customer's page |
| `/ban <id>` | Team | Block a customer |
| `/unban <id>` | Team | Unblock a customer |

---

## 💾 Backup and restore

The bot makes a backup every day in `data/backups`, keeps the last 14, and sends each one to the owner in Telegram. Backups contain customer data, so keep them private.

To go back to a backup, stop the bot and run:

```sh
npm run restore -- data/backups/bot-2027-01-02.db
```

Your current data is moved to a separate folder, not deleted.

---

## 🧑‍💻 For developers

```sh
npm run dev    # restart when a file changes
npm test       # run all tests
npm run lint   # check the code style
```

| Folder | What is inside |
|---|---|
| `src/bot` | Bot setup, error logging and spam protection |
| `src/handlers` | Menus, buttons and commands |
| `src/services` | Delivery, support, reports, broadcasts and backups |
| `src/repositories` | Everything that reads or writes the database |
| `src/db` | The database and its updates |
| `tests` | Tests, run against a fake Telegram |

---

## ©️ Copyright

Copyright © 2026-2027 [Ali Esmaeili](https://github.com/Esmaeili-Ali). All rights reserved.

You are welcome to read this code and learn from it. Please ask before you copy, publish or sell it.

---

## ⚠️ Disclaimer

**This project is for educational purposes only.** It shows how to build a Telegram bot with payments, support and reports.

It is not meant for selling illegal items or services, including VPNs where they are not allowed. You are responsible for following the laws of your country, and the author is not responsible for how others use this code.
