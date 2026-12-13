# Words that fit the place: "What kind of place is it?" (backlog D9)

Date: 2026-12-13. Status: design approved by the owner in chat ("add barangay or government as one, then go ahead").

## Intent
Aqona is pitched beyond shops: clinics, barangay halls, registrars, dental missions, events. Today every screen
says "shop": "What's your shop called?", "Report this shop", "The shop turned this screen off". A barangay
secretary or a clinic owner setting up reads that as "this isn't for us". The words should fit the place,
without making sign-up longer.

## Goals
- Onboarding asks "What kind of place is it?" on the existing name step (no new step), one tap, already answered
  ("Other") so someone in a hurry just types the name and goes on.
- Owner and staff pages say the right word: "your clinic", "Switch office", "Every counter in this event…".
- Customer pages stop saying "shop" at all: they use the place's own name, or neutral words.
- The owner can change the kind later in Settings.
- Aqona's admin sees each place's kind (who signs up: shops or clinics).

## Non-goals
- Different settings or features per kind (e.g. longer claim time for clinics). Possible later.
- A long industry list (barbershop, salon, car wash…): each choice must change the words, and these would all say "shop".
- The home page, privacy notice, plans and the admin screen keep saying "shop" (marketing and Aqona's own words).

## Anti-goals
- Onboarding feeling longer or asking for anything personal.
- Customer pages that read oddly in Taglish.

## The choices
| Choice shown | Stored | Word on owner/staff pages |
|---|---|---|
| Shop or food | `shop` | shop |
| Clinic | `clinic` | clinic |
| Office | `office` | office |
| Barangay or government | `government` | office |
| Event | `event` | event |
| Other (picked by default) | `other` | place |

Shops made before this change have no kind and are treated as `shop`, so their pages don't change.
The onboarding heading follows the pick: "What's your clinic called?" (Other: "What's your place called?").

## Approaches
- **A. One neutral word everywhere** ("place"), no setting. Cheapest, but flat for the shops that are most of the market.
- **B. The owner picks a kind; every page follows it.** Best fit, but customer pages would need every line × 5 words
  × 2 languages.
- **Chosen (owner): B on owner and staff pages, A on customer pages.** Customer pages use the place's name
  ("Report Dental Mission Brgy. 5", "Today at …") or neutral wording; owner and staff pages (English only) use the word.

## Builder's calls (owner can correct)
- Stored in the existing `organization.metadata` column as JSON (`{"kind":"clinic"}`): no migration, so no deploy
  ordering risk. Read with `json_extract` in SQL.
- The kind is changed in the counter page's Settings (owner only), next to the menu and promo settings that are
  already shared by every counter.
- Customer wording (EN | FIL), e.g. "For people at the shop" → "For people here" / "Para sa mga nandito";
  "Report this shop" → "Report this place" / "I-report ang lugar na ito"; "The shop turned this screen off" →
  "This screen was turned off". Exact lines are settled in the plan.
- Admin: a small kind label in the shop list and on the shop page.

## Left to the builder
How the choice chips look (follow the onboarding page's existing chip/plan styles), the exact list of strings,
and tests.
