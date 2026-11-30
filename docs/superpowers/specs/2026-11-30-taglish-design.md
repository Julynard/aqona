# Taglish for customers (backlog D2) — design

Date: 2026-11-30. Status: proposed (owner chose "the owner picks per counter" and the dictionary approach on 2026-11-30).
The wording below is a first draft for the owner to correct before anything is built.

## Why
Most customers at pilot shops (milk tea, food stalls, carinderias) are more at ease reading Taglish than English. The
customer pages are the only pages they see, so that's where the language matters.

## Goals
1. Every page a customer sees can be in English or Taglish: join page, waiting ticket, "your order is ready",
   finished screens, lock-screen alert, report form, "shop unavailable" page, and the TV display screen.
2. The **owner picks per counter** which language customers see first (Settings → "Language for customers:
   English / Taglish"). Default English, so nothing changes for existing shops.
3. Customers can switch on their phone with an **EN | FIL** button; the phone remembers their choice, and their
   ticket remembers it so the lock-screen alert comes in the same language.
4. The TV display screen follows the counter's setting (it's shared, so there's no button on it).

## Non-goals
- Staff and owner pages (counter page, dashboard, admin) stay in English.
- Pure formal Filipino. The register is everyday Taglish as spoken at a counter.
- Other languages (Cebuano, Ilocano…). The design allows adding them later.
- The home page, sign-in, privacy and about pages (later, if wanted).

## Anti-goals
- A customer seeing two languages mixed on one screen because a line was missed.
- An alert in a different language from the page the customer chose.
- Turning names, ticket numbers or the shop's own words (queue name) into Taglish.

## Approach (chosen)
A word list per language on each customer page, plus a small shared list on the server:
- **Pages:** each customer page has `const WORDS = { en: {…}, fil: {…} }` and `t(key)`. Static text carries
  `data-t="key"` and is filled at load; text set by the script uses `t(key)`. The toggle switches `LANG` and
  re-renders the current view. `<html lang>` follows (`en` / `fil`).
- **Server:** `src/i18n.ts` holds the lines the server writes itself: the lock-screen alert (title and body), the
  "ticket no longer in the queue" notices, the report reasons, and the "unavailable" page.
- **Setting:** `language: "en" | "fil"` in the counter's settings (saved in the queue's Durable Object with the other
  settings), shown on the counter page's Settings tab (owner only), and sent to the customer pages with the queue info.
- **Customer choice:** saved in the phone's `localStorage` (`aqonaLang`) and sent with "Take a number"; stored on the
  ticket (`lang`), so the alert uses it. Choosing again on the ticket page updates the ticket.
- **Which language shows:** the phone's saved choice if there is one, else the counter's setting.

Considered and dropped: a separate copy of each page per language. Most customer text is written by the page's
script as the queue moves (place in line, status, errors), so the copies would still need script word lists, and
every wording change would be made twice.

## Builder's calls (owner can change)
- The toggle sits at the top right of the customer pages: `EN | FIL`, the current one in bold.
- "You're 4th in line" becomes "Pang-4 ka sa pila" (small "Pang-" above the big number, "ka sa pila" below).
- Times and dates keep the phone's format.
- If a Taglish line is missing, the English one shows (a test makes sure none are missing).

## Wording (first draft, please correct)

### Join page
| English | Taglish |
|---|---|
| Take a number | Kumuha ng number |
| Opened inside Google or Facebook? | Nasa Google o Facebook app ka ba? |
| Alerts won't reach a locked phone from here. Open this page in Chrome or Safari. | Hindi aabot ang alert sa naka-lock na phone kapag dito mo binuksan. Buksan ito sa Chrome o Safari. |
| Open in browser | Buksan sa browser |
| Your name (optional, so staff can call you) | Pangalan mo (optional, para matawag ka ng staff) |
| For people at the shop | Para sa mga nandito sa shop |
| When you tap "Take a number", allow location so we can check you're here. It's checked once and never saved. | Pag-tap mo ng "Kumuha ng number", i-allow ang location para makita naming nandito ka. Isang beses lang ito titingnan at hindi ise-save. |
| No location? Use a code from the staff | Walang location? Gamitin ang code mula sa staff |
| Today's code (ask the staff) | Code ngayong araw (itanong sa staff) |
| No one ahead of you / 3 ahead of you | Walang nauuna sa 'yo / 3 ang nauuna sa 'yo |
| about 12 min | mga 12 min |
| No app. No sign-up. No phone number. | Walang app. Walang sign-up. Walang phone number. |
| We'll notify this phone when it's your turn. | Aabisuhan namin ang phone na ito pag ikaw na. |
| Report this shop | I-report ang shop |
| Taking a number… | Kumukuha ng number… |

### Join errors
| English | Taglish |
|---|---|
| This counter is paused. Please ask the staff. | Naka-pause ang counter na ito. Magtanong sa staff. |
| The queue is full right now. Please ask the staff. | Puno ang pila ngayon. Magtanong sa staff. |
| Too many tries from this network. Wait a minute, then try again. | Sobrang daming try mula sa network na ito. Maghintay ng isang minuto, tapos subukan ulit. |
| We couldn't check this phone. Try again, or open this page in Chrome or Safari. | Hindi namin ma-check ang phone na ito. Subukan ulit, o buksan ito sa Chrome o Safari. |
| That code didn't work. Check it with the staff. | Mali ang code. I-check ito sa staff. |
| We couldn't get your location. Allow location and try again, or ask the staff for today's code. | Hindi namin makuha ang location mo. I-allow ang location at subukan ulit, o humingi ng code sa staff. |
| You seem to be away from the shop. Come to the counter, or ask the staff for today's code. | Mukhang malayo ka sa shop. Pumunta sa counter, o humingi ng code sa staff. |
| Could not join. Please try again. | Hindi makakuha ng number. Subukan ulit. |
| No connection. Check your internet and try again. | Walang connection. I-check ang internet mo at subukan ulit. |

### Waiting ticket
| English | Taglish |
|---|---|
| You're 4th in line | Pang-4 ka sa pila |
| About 12 minutes | Mga 12 minuto |
| joined 10:05 AM | pumila 10:05 AM |
| We'll buzz this phone when your order is ready. Keep this page open. | Ibu-buzz namin ang phone na ito pag ready na ang order mo. Huwag isara ang page na ito. |
| Connecting… / Reconnecting… | Kumokonekta… / Kumokonekta ulit… |
| Live. Your place moves the moment the line does. | Live. Gumagalaw ang puwesto mo kasabay ng pila. |
| Turn on alerts | I-on ang alerts |
| Alert me even if my phone is locked | I-alert ako kahit naka-lock ang phone |
| iPhone: for alerts while your phone is locked, tap Share, then Add to Home Screen, and open Aqona from your home screen. | iPhone: para may alert kahit naka-lock, i-tap ang Share, tapos Add to Home Screen, at buksan ang Aqona mula sa home screen. |
| Lock-screen alerts and keeping the screen on need a secure (https) link. | Kailangan ng secure (https) link para sa lock-screen alerts at para hindi mamatay ang screen. |
| Lock-screen alerts are blocked in your browser settings. Keep this page open. | Naka-block ang lock-screen alerts sa browser settings mo. Huwag isara ang page na ito. |
| Lock-screen alerts couldn't be turned on on this phone. Keep this page open. | Hindi ma-on ang lock-screen alerts sa phone na ito. Huwag isara ang page na ito. |
| Your screen may turn off. Keep this page open. | Baka mamatay ang screen mo. Huwag isara ang page na ito. |

### Order ready
| English | Taglish |
|---|---|
| Your order is ready. | Ready na ang order mo. |
| Come to the counter. | Pumunta na sa counter. |
| left to claim it | para kunin ito |
| I'm on my way | Papunta na ako |
| Thanks! See you at the counter. | Salamat! Kita tayo sa counter. |
| Time's up. | Ubos na ang oras. |
| Please talk to the staff, they can still serve you. | Kausapin ang staff, puwede ka pa rin nilang asikasuhin. |
| You're marked as a no-show. | Na-mark ka bilang no-show. |

### Finished
| English | Taglish |
|---|---|
| Thank you! / Order collected. Enjoy! | Salamat! / Nakuha mo na ang order mo. Enjoy! |
| New day. / The queue was reset for a new day. Please join again. | Bagong araw. / Na-reset ang pila para sa bagong araw. Kumuha ulit ng number. |
| Removed. / Your ticket was removed from the queue. | Tinanggal. / Tinanggal ang ticket mo sa pila. |
| Closed. / This queue was closed. Please ask the staff. | Sarado. / Sarado na ang pila na ito. Magtanong sa staff. |
| That ticket is no longer in the queue. You can join again. | Wala na sa pila ang ticket na 'yon. Puwede kang kumuha ulit. |
| Take a new number | Kumuha ng bagong number |

### Lock-screen alert
| English | Taglish |
|---|---|
| Your order is ready · No. 012 | Ready na ang order mo · No. 012 |
| Ana, come to the counter at Ana's Milk Tea. | Ana, pumunta na sa counter ng Ana's Milk Tea. |
| Come to the counter at Ana's Milk Tea. | Pumunta na sa counter ng Ana's Milk Tea. |

### Report form
| English | Taglish |
|---|---|
| Report Ana's Milk Tea | I-report ang Ana's Milk Tea |
| What's wrong? | Ano ang problema? |
| It's fake or a scam | Peke o scam |
| The name or content is offensive | Bastos o nakakasakit ang pangalan o laman |
| It's spam | Spam |
| Something else | Iba pa |
| Details (optional) | Detalye (optional) |
| Don't type your name, phone number or other personal details. | Huwag ilagay ang pangalan, phone number o iba pang personal na detalye mo. |
| Send report | I-send ang report |
| Thanks. Aqona will look into it. | Salamat. Titingnan ito ng Aqona. |
| Pick what's wrong. | Pumili kung ano ang problema. |
| Too many reports from this device. Try again in a minute. | Sobrang daming report mula sa device na ito. Subukan ulit pagkalipas ng isang minuto. |
| We couldn't check you're a person. Please try again. | Hindi namin ma-check na tao ka. Subukan ulit. |
| Something went wrong. Please try again. | May nagkamali. Subukan ulit. |

### Shop unavailable
| English | Taglish |
|---|---|
| This shop is unavailable. | Hindi available ang shop na ito. |
| You can't take a number here right now. | Hindi ka makakakuha ng number dito ngayon. |

### TV display screen
| English | Taglish |
|---|---|
| Now calling | Tinatawag na |
| Please come to the counter | Pumunta na sa counter |
| No one is being called right now. | Wala pang tinatawag. |
| Not called yet? Your phone will buzz. | Hindi ka pa tinatawag? Magbu-buzz ang phone mo. |
| Preparing / 5 in line | Inihahanda / 5 sa pila |
| About 12 min wait right now | Mga 12 min ang hintay ngayon |
| Free Wi-Fi / No mobile data? Scan this first. | Libreng Wi-Fi / Walang mobile data? I-scan muna ito. |
| Network / Password / Open network | Network / Password / Walang password |
| Scan to join | I-scan para pumila |
| No app. No sign-up. Get buzzed. | Walang app. Walang sign-up. Ibu-buzz ka namin. |
| This counter is paused. / Please ask the staff. | Naka-pause ang counter na ito. / Magtanong sa staff. |
| Screen turned off / The shop turned this screen off. Your phone will still buzz. | Naka-off ang screen / Pinatay ng shop ang screen na ito. Magbu-buzz pa rin ang phone mo. |
| Tap to turn on sound | I-tap para may tunog |

### Counter Settings (owner, stays in English)
- "Language for customers: English / Taglish. Customers can still switch on their phone. The TV display follows this."

## What's left to the builder
- The key names and how each page's word list is laid out.
- Exact position and look of the EN | FIL toggle, within the customer page design.
- Tests: every key has both languages (no missing Taglish); the server alert in both languages; the setting saved
  and returned; a ticket's language used for its alert; smoke for the toggle and the setting; browser check that a
  Taglish page has no English left in its visible text (except names, numbers and brand words).
