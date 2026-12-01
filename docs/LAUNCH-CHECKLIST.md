# Launch checklist: the legal basics for an app built on Glasswork UI

Before an app made from `base-app` goes in front of real users, go down this list. It is the
common "don't get sued when you launch" checklist, mapped onto what the template already does
and what each app still has to add. It is written for the UK (UK GDPR, the Data Protection Act
2018, PECR for cookies, the Consumer Contracts Regulations 2013 and the Consumer Rights Act
2015); the EU rules are close enough that an app done this way is most of the way there.

This is a practical checklist, not legal advice.

## What the template already gives you

| Item | Where |
|---|---|
| No tracking cookies. The only cookies are the session (strictly necessary) and the theme preference the user picks; both are exempt from consent, so **no cookie banner is needed** until an app adds analytics or ads | `base-app/server/infra/http/cookies.ts`, `packages/ui/src/theme/themeCookie.ts` |
| Passwords hashed, sessions in http-only cookies, secrets only in the environment, data encrypted in transit (HTTPS) and at rest by the database host | `ENGINEERING.md`, `base-app/server/services/passwords.ts` |
| Retention: read notifications, finished jobs, sent emails and audit events are pruned on a schedule | `base-app/server/services/housekeeping.ts` |
| AI is visible: the assistant's replies sit in the chat, and anything it would change is drafted on an approval card first | `packages/ui/src/ai/`, `base-app/server/services/actions/` |
| Every piece of third-party code keeps its licence and notice | `NOTICE`, `packages/ui/THIRD_PARTY_NOTICES.md` |

## What each app must add before launch

| # | Item | What "done" looks like |
|---|---|---|
| 1 | **Privacy notice** | A page in plain words: who is responsible (the controller), what is collected and why (the lawful basis), how long it is kept, who else handles it (hosting, database, email, the AI providers the assistant calls: Anthropic, Google), the user's rights and how to use them, and the ICO. Linked from the sign-in page and the app's footer or menu |
| 2 | **Terms of use** | What the app is for, acceptable use, that it is provided as is, the liability cap, and which law applies. Needed when the public can sign up; an internal tool for one organisation can rely on that organisation's own policies |
| 3 | **Consent before collecting** | Consent only where it is the lawful basis (marketing emails, optional tracking, precise location): asked for before collecting, unticked by default, as easy to withdraw as to give. Location from the browser is asked for by the browser; say why in the app first |
| 4 | **Only what is needed** | Every column holding personal data has a reason. Drop what nobody reads; round or zone precise locations; keep free-text away from things that need no free text |
| 5 | **Encrypted** | HTTPS only; the database host encrypts at rest; backups too. No personal data in logs |
| 6 | **Deleting an account** | A person can ask for their data to be erased and it actually is: their account, sessions, tokens, push subscriptions and saved chats deleted, and their name replaced with "Former user" in history that must stay. The template has suspend, not erase: add an erase action before letting the public sign up |
| 7 | **Cookie banner only if tracking** | None needed with the template as it is. Add one (with a real "Reject") the day you add analytics, ads or any third-party script that sets cookies |
| 8 | **Name not trademarked** | Search the UK IPO (`trademarks.ipo.gov.uk`), EUIPO and USPTO for the name in your classes (9 and 42 for software) and check the domain and app store names |
| 9 | **Nothing copied** | Your own copy, your own screenshots, your own layout. The kit is fine to build on under its licence; a competitor's text, logo or design is not |
| 10 | **Fonts, images, icons licensed** | Fonts: Geist is SIL OFL. Icons: Lucide paths (ISC, in the notices). Images: your own, or with a licence you can show. Keep a note of where each one came from |
| 11 | **Open-source licences** | Ship `NOTICE` and the third-party notices with the app; run `npx license-checker --production --summary` (pinned) and look for anything that is not MIT, ISC, BSD, Apache-2.0 or OFL |
| 12 | **Refunds and cancellation** | If you sell to consumers online: the 14-day cancellation right, and for digital content the express "start now and lose the right to cancel" acknowledgement before delivery |
| 13 | **Easy to cancel** | A subscription can be cancelled online, in as few steps as it took to start |
| 14 | **No fake reviews** | Only real reviews and testimonials, from real users, with their permission. Never bought, written yourself, or filtered to hide the bad ones (illegal in the UK since April 2025) |
| 15 | **Claims you can prove** | Every claim in the app and its marketing has evidence behind it. No "bank-grade", "GDPR certified", "100% accurate", "99.99% uptime" unless it is measured and true |
| 16 | **AI disclosed** | Say where AI writes or decides something ("answers are written by AI and can be wrong"); never present an AI as a person |

## Structure (not code)

In the UK the "form an LLC" item means choosing between trading as a **sole trader** (simple,
but you are personally liable for the business's debts and claims) and a **limited company**
(Companies House, about £50 to register, a separate legal person that limits what you can lose,
with yearly accounts and a confirmation statement). Professional indemnity insurance covers the
same worry from the other side. Take a solicitor's or accountant's view before scaling.
