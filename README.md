# Patteson Social Club Snooker Booking

A free website for booking the club's two snooker tables, with payment tracking for the treasurer.

- **Website** (`index.html`, `app.js`, `style.css`) is hosted on GitHub Pages from this repository.
- **Data** is stored in a Google Sheet, read and updated by a Google Apps Script (`apps-script/Code.gs`). It is separate from the ladder and league data.

## Rules

- Two tables, 08:00 to 22:00, every day of the year. Bookings start on the hour or half hour, in half-hour steps.
- Members can book up to 5 hours at a time and up to 14 days ahead. There is no limit on how many bookings they make. The admin has no limit on length or how far ahead.
- One player books and enters their PIN. The second player's forename and surname are required but they do not need to confirm. **Just me** needs no second player and is recorded as Practice.
- Players choose Friendly, Ladder or League, and cash or BACS. The fee is £2 per half hour for the table, shown before booking. The person who books is the one who owes it.
- Until the start time, members can edit the day, table, times, second player, game and payment method, as long as the new time is free. The reference stays the same. Once a session is paid, its length cannot change unless the admin marks it as not paid first. The admin can edit any member's upcoming booking.
- Members can cancel until the start time. After that the fee stands, unless the admin cancels the session.
- Anyone can see who has booked each table. Payments, PINs and contact details are only visible to the admin, and a member can check what they owe with their PIN.

Visitors can switch between **Day**, **Week** and **Month** views. Week and month show how busy each table is; tapping a day opens it for booking. They look ahead only: past sessions are in Admin.

## Adding members

People in the ladder or league sheets can book straight away with their own PIN. For everyone else, open **Admin > Members > Add members** and type or paste one person per line: name, mobile, email (the last two are optional). Each gets a PIN, and **Send PIN** opens a ready-written WhatsApp message.

They can book Friendly and Practice sessions. Ladder and League are only offered to people listed as active in those sheets. If a member joins the ladder or league later, add them there under the same name: the option appears within 10 minutes, and they use their ladder or league PIN from then on.

## For the treasurer

Open **Admin** at the bottom of the page.

- Every booking has a reference such as **SN1001**, which players put on the bank payment or envelope.
- **Sessions and payments:** choose two dates, filter by status, tick sessions and mark them as paid. **Download for Excel** saves the sessions shown.
- **Who owes what:** everything unpaid, by member, whatever the date. **WhatsApp** and **Email** open a ready-written reminder for you to check and send. Mobile numbers come from the ladder and league sheets; add email addresses under **Contact details**.
- **Income:** choose a period or your own dates, tick any mix of Friendly, Ladder, League and Practice, and see sessions, hours, cash, BACS and what is still unpaid. It can be downloaded too.
- If a paid session is cancelled it is listed under **Refund due**. Tick it and choose **Mark ticked as refunded** when done.
- **Book or reserve tables:** club use (no fee) or a booking for a member, one or all tables, repeated daily or weekly.

Paid and cancelled sessions are deleted after two years. Unpaid ones are never deleted.

## Setting up (one time only)

1. Go to <https://sheets.new> and name the sheet **Snooker Bookings**.
2. **Extensions > Apps Script**: delete what is there and paste in all of `apps-script/Code.gs`.
3. Paste the **Snooker Ladder** and **Snooker League** sheet IDs between the quotes in `LADDER_SHEET_ID` and `LEAGUE_SHEET_ID` (the long code in each spreadsheet's address). Players then book with the PIN they already have. Save.
4. Choose **setup** from the function drop-down and click **Run**. Allow the permissions. The run log shows your admin PIN and how many players were found (the PIN is also in the **Settings** tab).
5. **Deploy > New deployment**, cog, **Web app**: Execute as **Me**, Who has access **Anyone**. Deploy and copy the URL ending `/exec`.
6. Paste that URL into `config.js`.
7. In this repository, **Settings > Pages**: deploy from **main**, **/ (root)**. The site appears at <https://adam-gibson.github.io/snooker_booking/>.
8. Open the site, go to **Admin > Settings** and add the club's bank details.

### Clearing test bookings before going live

In the **Snooker Bookings** sheet:

1. **Bookings** tab: select everything from row 2 down and press **Delete**. Keep row 1.
2. **Settings** tab: clear both cells in the `lastRef` row, so references start again at SN1001.
3. **Log** tab (optional): clear everything from row 2 down.

Members, PINs, contact details and other settings are kept. This cannot be undone from the booking site, though **File > Version history** in the sheet can restore it.

To update the script later, paste the new code, then **Deploy > Manage deployments**, pencil, **Version: New version**, Deploy. The URL stays the same.

People are matched by name across the sheets. If someone's name changes, their earlier sessions stay under the old name.
