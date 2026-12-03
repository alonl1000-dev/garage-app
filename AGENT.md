# Rules for the garage PC program (opens cards in Nesher)

The phone app saves an intake to Supabase (`intakes`). A trigger turns it into an `open_card` task
(`agent_tasks.payload` = the intake row). The program on the garage PC claims the task with
`claim_next_task`, works in Nesher, and reports with `finish_task` (`result.card` = the card number).

## 1. One car, one open card

Before opening a card, look in Nesher for an **open card for the same plate** (`payload.plate`).

- **No open card:** open a new card as usual: customer complaint, km, and all `payload.lines`.
- **A card is already open:** do **not** open a second card. Add to the open card only:
  - the service lines from the kit (`kit_code` / `kit_name`), or the repair and the parts used,
    i.e. every line in `payload.lines` that the card does not already have (same item number and
    description); lines already on the card are left as they are;
  - the complaint: append the new complaint to the card's complaint field, after what is already there;
  - km: update only if the new km is higher.

  Report `finish_task(..., 'done', {"card": "<the open card's number>", "appended": true})`.

## 2. Lines

Each line in `payload.lines`:

| field | meaning |
|---|---|
| `type` | `job` (labor), `part`, or `note` (text for the mechanic; not a Nesher line) |
| `sku`, `vnd` | Nesher item / job code and vendor. Empty for a job without a code (enter by description) |
| `desc`, `qty`, `unit`, `price` | as in Nesher. `price: null` = use Nesher's price (jobs: 160 ₪/hour) |
| `manual: true` | a part with no item number yet (e.g. a brake disc for a model that has none in Nesher). Add it as a text line, or leave it and set the task to `manual` with a note, so the mechanic or manager enters the item |

## 3. Extras the app offers with every service

| option | lines |
|---|---|
| front / rear brakes + turning | job `פרו"ה בלמים קדמי/אחורי` 0.8 h · pad set (front: item 7 `סט דיסקיות קדמי` ₪234, rear: item 67 `סט רפידות אחורי` ₪217) · item 6 `חריטה צלחות` × 2 |
| front / rear brakes + new disc | job `פרו"ה בלמים קדמי/אחורי` 0.8 h · pad set · brake disc × 2 (no turning) |
| flushing + oil additive (offered when km is more than 1,500 past the service) | item 10 `פלאשינג` · item 260027 `תוסף שמן (מונע עשן)`. No labor |

The brake disc depends on the model and has no general item in Nesher, so it comes as a `manual`
line (no item number): the mechanic or manager enters the item.

## 4. New vehicle: the `customer` field (since 03/12)

`intakes.customer` (jsonb, nullable) says who the vehicle belongs to when it is not in Nesher yet.

| value | meaning |
|---|---|
| `null` | older intake, no customer data |
| `{"type":"existing"}` | the vehicle is in Nesher (or the user said so): normal flow |
| `{"type":"albar","customerNo":"1893","name":"","phone":"","orderNo":""}` | new Albar vehicle. name / phone (digits) / orderNo may be empty |
| `{"type":"other","customerNo":null,"name":"...","phone":"<digits>"}` | new private customer; name and phone are always filled |

Rules:
- If the plate already exists in Nesher, ignore `customer` completely.
- Albar new vehicle (Alon, 03/12): plate + Tab, answer כן to "האם להקים רכב חדש", right-click the word יצרן, then
  "שאילתת פרטי רכב ממאגר משרד התחבורה" > העבר לכרטיס, customer number 1893 + Tab (name and phones come by themselves),
  then the normal card flow. If the Ministry has no data, set the intake to `manual` (make/model are typed from the licence).
- `other` is not automated yet: set the intake to `manual`.
- The Albar work-order photo, when taken, is at `intake-photos/<intake id>/order.jpg`.

### `nesher_vehicles` (plates that exist in Nesher)

Table `public.nesher_vehicles (plate text pk, customer_no, make_code, model_code, synced_at)`. The agent role can write it;
staff can only read it. Keep it to these columns: no names or phones. `plate` is digits only, like `intakes.plate`.
The agent fills it from the Nesher vehicles file (read-only), once a day. The app skips its customer step for a listed plate,
and trusts "not listed" only when the table has more than 1,000 rows.

## 5. Keypad code (`kodan`, since 03/12)

`intakes.kodan` (text, nullable, max 10): the car's immobiliser keypad code, optional. It is sensitive (it starts the car):
never log it. Nesher keeps it per vehicle in the card's קודן field (nsfavcar.ALARM, 10 chars). Type it only when the intake has one
and Nesher's field is empty; never overwrite an existing value.
