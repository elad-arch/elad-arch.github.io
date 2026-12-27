# המצפן על שרת פרטי

מריץ את המצפן בכתובת Tailscale משלו, לצד BankBox, במקום Vercel. הדפדפן פונה רק לכתובת הזו, ולכן הסנכרון מהבנק אמור לעבוד גם כש-iCloud Private Relay פעיל.

```
טלפון ──HTTPS (Tailscale)──> mazpen ──> קבצי האפליקציה
                                    ├──> JSONbin   (גיבוי מוצפן)
                                    └──> BankBox   (רק GET /api/mazpen/v1/summary)
```

לא נפתח אף פורט בשרת או בראוטר, ואין Tailscale Funnel.

## דרישות
- BankBox רץ באותו שרת עם docker compose, מתיקייה בשם `bankbox` (הרשת שלו נקראת `bankbox_default`. לבדיקה: `docker network ls`).
- ב-Tailscale מופעלים MagicDNS ו-HTTPS (כבר נדרש ל-BankBox).

## התקנה
כל המפתחות מוזנים **רק בשרת**. לא בצ'אט ולא בריפו.

1. מורידים את הקוד לשרת:
   ```
   git clone https://github.com/elad-arch/elad-arch.github.io.git ~/mazpen
   cd ~/mazpen/server
   cp env.example .env && chmod 600 .env
   ```
2. ב-Tailscale (Settings ← Keys) יוצרים מפתח חד-פעמי (לא Reusable), ומזינים אותו ב-`.env` בשורה `TS_AUTHKEY`.
3. מזינים ב-`.env` את `JSONBIN_MASTER_KEY` ואת `JSONBIN_BIN_ID`, אותם ערכים כמו ב-Vercel (אם Vercel לא מציג אותם, הם נמצאים בחשבון ב-jsonbin.io). חובה: בלעדיהם אי אפשר להיכנס במכשיר חדש, כי הנתונים נטענים מהגיבוי. את `JSONBIN_MASTER_KEY` כותבים בין גרשיים בודדים (`'...'`), כי יש בו סימני `$` ש-Docker היה משנה.
4. מפעילים:
   ```
   docker compose up -d --build
   docker compose ps
   docker compose logs --tail 30
   ```
5. באתר הניהול של Tailscale, במכונה `mazpen`: בודקים את הכתובת המלאה, ומכבים את תפוגת המפתח (Disable key expiry), כדי שהשרת לא יתנתק אחרי כמה חודשים.
6. מוחקים את הערך של `TS_AUTHKEY` מ-`.env`. הזהות נשמרת ב-volume.

## חיבור ל-BankBox
במצפן, בתפריט ⋯ ← חיבור ל-BankBox, מזינים רק את מפתח הגישה מ-BankBox. אם הנתונים נטענו מהגיבוי, המפתח כבר שמור. המצפן פונה לכתובת של עצמו, והשרת מעביר את הבקשה ל-BankBox. אין צורך להוסיף את הכתובת ל-`MAZPEN_ORIGINS`.

## עדכון גרסה
```
~/mazpen/server/update.sh
```

## תקלות
- **האתר לא נפתח:** Tailscale מחובר בטלפון? מה מופיע ב-`docker compose logs tailscale`?
- **`network bankbox_default not found`:** BankBox לא רץ, או שהתיקייה שלו בשם אחר. מעדכנים את השם ב-`docker-compose.yml`.
- **הסנכרון מחזיר שגיאה:** `docker compose logs app`. השורה `[bankbox]` מראה אם BankBox לא ענה.
- **הגיבוי נכשל:** מפתחות JSONbin חסרים או שגויים ב-`.env`. אחרי שינוי מריצים שוב `docker compose up -d`.

## הסרה
`docker compose down` עוצר את המצפן בלי לגעת ב-BankBox. הוספת `-v` מוחקת גם את הזהות ב-Tailscale. הנתונים עצמם נמצאים במכשיר ובגיבוי, ולא בשרת.
