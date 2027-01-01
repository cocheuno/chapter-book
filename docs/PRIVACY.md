# What is public, and what is not

A **public GitHub repository** is the right place for Chapter Book’s *code* and *design*. It is the wrong place for the chapter’s *people*, *passwords*, and *host secrets*.

Those three live in different rooms.

| Room | Lives in | Public GitHub? |
| --- | --- | --- |
| Source and design docs | This repository | Yes |
| Demo seed (fictional parishes, `.example` emails) | This repository | Yes — it is not real |
| Public website copy (Gold Masses, articles, documents, courses) | This repository *as sample copy*; live edits in the database | Sample only. Live copy is edited in **Website** and stored in the database |
| Real people, partners, RSVPs, dietary notes, mail | Postgres (the chapter’s database) | **Never** |
| Sign-in passwords | Hashed in the auth tables of that database | **Never** |
| `DATABASE_URL`, `BETTER_AUTH_SECRET`, mail-host keys | The host’s environment (Vercel / Neon), not files | **Never** |

## Secrets (keys, not people)

The app **does not** read a committed `.env` file. On a real deploy the host injects:

- `DATABASE_URL` — the chapter’s Postgres
- `BETTER_AUTH_SECRET` — signs sessions
- OAuth client credentials for Google / X, if you use them

Rules:

1. Do not create `.env`, `.env.local`, or paste keys into `docs/` or issues.
2. Do not put connection strings in screenshots or chat logs that you later commit.
3. Rotate a secret if it ever lands in git. Treat history as public forever.
4. The mail service's key and signing secret live only in the host's variables, for Production.

`.gitignore` already excludes `.env*`, keys, dumps, and builder internals.

## Real chapter information (people, not keys)

The book of people is **not** in git. It is rows in Postgres, scoped to the signed-in chapter.

- First sign-in does **not** seed a dummy membership list. Enter real people, partners, and gatherings in the live book (Neon). Do not put those rows in git.
- The public site seed copies **already-public** Wisconsin chapter material (Mass times, parish addresses, article DOIs). That is website copy, not the CRM. Live website copy is still edited from **Website** and stored in `site_settings` / `site_items`.
- Exports (nametag CSV, mail recipient lists) stay on the operator’s machine. Do not add them to the repo.
- GitHub issues and pull requests should use roles (“the pastor at the host parish”), not home addresses or personal emails.

When the chapter is live:

- Leadership signs in to Chapter Book. Two-step sign-in is available and required for admins.
- Visitors read the public site without an account.
- Nobody clones the repo in order to get the membership list — they cannot; it is not there.

## Forget and the after-event purge

An admin runs these from the desk. Nothing else rewrites these rows.

**Forget** removes the person's name, contact details, notes and dietary needs, other emails, tags, relationships, roles and offices, and their registration details: form answers, emergency contacts, grade, school, the consent link, and their name in confirmation emails (replaced with "Removed person"). Where they signed a consent as a guardian, their name and contact details are removed. The consent row stays, with the consent date, method, consent text, and photo release. Purchaser source fields and payment notes are cleared. Their attendance stays in event counts as "Removed person". Their attendee app links and their entry in the app's people list are deleted, with the comments and photos they posted in the app and every private message they sent or received. Activity-log entries of people merged into this person are blanked. A forgotten person cannot be edited afterwards.

**After-event purge** runs 30 days after the event's last day. For every attendee of that event it clears emergency contacts, medical notes, dietary needs and allergies, accessibility needs, form notes, roommate names, dietary tags, and guardians' phone and email. It deletes the event's attendee app links, people-list entries, comments, photos and private messages, so the app's private links stop opening, and turns the event's app off. From that day the app cannot be turned on again, so no new link can be made. It also clears the RSVP dietary note for that event and the network address recorded with a signature. It keeps guardian name, relationship, signed name, signed date, method, photo release, consent text, attendee names, tickets, payments, housing nights, and whether the person asked for housing information. A dietary note saved on the person's own People entry stays until an editor changes it or the person is forgotten. A guardian's own People entry stays until Forget is used on it.

## Attendee app

The public address of an event's app shows only what the event's public page shows, plus each session's room, the directions and the parking note. An attendee's own link opens their name, tickets, registration code and check-in code, so it must be sent only to that attendee. The purchaser can make a link for each attendee on their registration, until that attendee turns on private messages. When staff give a ticket to a different person, the earlier holder's email, form answers, emergency contact, links, people-list entry, comments, photos and private messages are deleted from it, and the ticket moves to the new person's own contact record.

The people list is for adults with a complete registration. It holds only those who joined it: name, what they do and where they are from, what to ask them about, and their email if they chose to show it. An attendee who leaves the list disappears from it at once. What they typed is kept, for them and in the admin's full export, until Forget or the after-event purge.

Comments and photos in the app can be read by every adult with a complete registration for that event, under the name on the registration. The public cannot see them. Editors see them on the event's "Attendee app" desk, with how many people reported each one. The desk does not show who reported it. A photo's place, time and phone details are removed before it is stored. Deleting or removing a comment deletes its photos at once, though a phone that already opened a photo can keep a copy. An attendee can delete their own comments while comments are on and their link works. A refunded or cancelled person's comments stay until staff remove them or the after-event purge, whichever is first; the desk marks them. Comments are in the admin's full export. Photos are not.

Private messages are between two attendees. The app shows them to those two only. Turning messages on gives the attendee a new link and ends the earlier ones, so the purchaser cannot open them. If one of the two reports the conversation, editors can read what was written up to that moment, with the names of both, until they close the report. The activity log records each time. Messages are not in any export. They are stored as plain text, so someone with access to the database itself could read them. Forget, a ticket given to someone else, and the after-event purge delete them for both people.

## Email

When email is on, the mail service (Resend) receives the purchaser's email address, the subject, and the text of each registration message: names of the attendees, the registration code, amounts, and the link to the registration page. It never receives form answers, dietary or accessibility needs, or guardian details. Only Production sends. The book keeps the text of each message. **Forget** also stops any message to that person that has not gone out. It cannot recall one that was sent, or remove the mail service's own record of it.

## Viewers

On the registration desk a viewer sees the purchaser's name, the code, the status, and the totals, plus each attendee's name, tickets, and cancelled status, and a Needs care badge when a dietary need, an accessibility need, a note, or a dietary tag is present. A viewer does not receive form answers, dietary text, accessibility text, emergency contacts, email, phone, minor or consent flags, or review changes. A viewer cannot open a mailing.

In People, organizations, guest lists, search and segments a viewer sees names, titles, city and state, roles, tags and attendance, and never email, phone, street address, website, dietary text, notes, or the text of logged contacts.

Event email exports: the event page can export the emails of an event's guests for one message. Unsubscribed, do-not-contact, deceased and forgotten people are left out. Each export is in the activity log. Use Bcc, and delete the file when the message is sent.

Attendee and saved-list exports: the attendee export holds form answers, dietary and accessibility needs, and adults' emergency contacts. It never holds guardian details or medical notes. A saved-list export holds contact details. Both are for editors and admins, and each is in the activity log. The after-event purge and Forget cannot reach a file that was already downloaded, so delete it once it has been used.

## Sign-in records

The sign-in limit stores the network address of each sign-in attempt for at most about a day. Expired sessions are deleted a day after they expire. Both are removed the next time anyone signs in.

## Before every push (short checklist)

- [ ] No `.env` or key files
- [ ] No real emails, phones, or street addresses in `src/` or `docs/`
- [ ] No database dumps or nametag CSVs
- [ ] Seed still uses `.example` addresses
- [ ] Commit message does not paste a secret “for debugging”

If a real member record was ever committed, it is not enough to delete the file on `main`. Assume GitHub history still has it, rewrite or rotate, and treat that person as notified.
