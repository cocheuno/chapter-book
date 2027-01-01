# Payments runbook

For the treasurer. The book collects the form. Stripe collects the card, through the ticket's Payment Link. Stripe then tells the book, which marks the registration paid and emails the receipt. This works once "Connecting Stripe" below is done. Until then, someone records each payment here.

Read with `docs/PAYMENTS.md` (Current model) and `docs/HOSTING.md`.

## Before opening

Each paid ticket needs a Stripe Payment Link whose price equals the price in the book. An admin pastes that link into the ticket. An editor cannot.

Prove the path once, with a chapter card: buy one ticket, find the payment in Stripe, press Mark paid in the book, then refund it in Stripe and cancel it on the desk. After that, an admin may turn registration on for the event. The host flag `BOOK_REGISTRATION` must already be `on` on Production, and both spam-check keys must be set.

In Stripe, edit each paid ticket's Payment Link: under After payment, choose Don't show confirmation page and enter the return address shown on the event's Registration setup page (<your site>/p/<event page>/paid). After paying, the buyer comes back to their registration page, which thanks them and says the payment is usually confirmed within a few minutes. Editing the link keeps its address, so the ticket in the book does not change.

## Connecting Stripe (once)

1. In Stripe, in live mode, open Workbench, then Webhooks, and create an event destination for your own account.
2. Choose the **Snapshot** payload. The short form ("Thin") does not say what was paid, and the book refuses it.
3. Select two events: `checkout.session.completed` and `checkout.session.async_payment_succeeded`.
4. Choose Webhook endpoint, and enter `<your site>/api/stripe/events`.
5. Reveal the signing secret (`whsec_...`). In Vercel, save it as `STRIPE_WEBHOOK_SECRET` for Production only, and redeploy Production.

Payments made before this stay as they are. Record those by hand.

The book's email is the receipt. To avoid a second one, turn off Stripe's own receipt for successful payments (Settings, Customer emails).

## Every day while registration is open

Look at the home page for a task that starts "Check a Stripe payment". The book makes one, and changes nothing else, when a payment does not fit its registration: no registration code, a different amount, or a registration that was already paid, cancelled, refunded or free. The task gives the code and the payment ID. Find the payment in Stripe, then either record it as below or refund it in Stripe.

If Stripe shows a failed delivery under Webhooks, open it, read the reason, and press Resend after fixing it. Stripe also tries again by itself for three days.

## Recording a card payment by hand

In Stripe, find the payment and its registration code. The Payment Link carries it as `client_reference_id`.

In the book, open the event's Registrations and find that code. Press Mark paid. Enter the amount and the payment ID (`pi_...`). Add a note if it helps.

If the amount is not the registration total, the book asks you to confirm before it records the payment.

## Recording a check or cash payment

On the event's Registrations desk:

1. Open the registration and press Mark paid.
2. Under "How was it paid?", choose Check or Cash. Stripe stays the default for a card payment.
3. For a check, enter the check number. For cash, enter who received the cash in "Who received it (required)". A cash entry needs the receiver's name. Then enter the amount and press Mark paid.

One check may pay more than one registration. Enter that check number on each one. Leave the Stripe payment ID empty for a check or cash payment.

## Unpaid after the hold

A paid registration holds its seats for the event's hold (72 hours unless the page says otherwise). Holds are released only when an editor presses "Release lapsed holds". The public form never releases them. Releasing frees the seats.

A card payment that Stripe reports late is recorded by itself, with the same red note. For any other, open the expired registration and press "Mark paid (hold expired)". Enter the amount and the Stripe payment id. The person is put back even if the event is full. Read the red note and press "Reviewed" when it has been handled. Refund in Stripe only if the chapter cannot seat them.

## A task says a web registration was linked

Open the person. Check the registration is really theirs. Cancel it if not.

## Paid twice

Refund the extra payment in Stripe. Note it on the registration.

## Refunds

Refund in Stripe first. Then, on the desk, press "Refunded in Stripe — cancel" and enter the refund ID (`re_...`). The book records the net amount already marked paid, and cancels the registration.

## Price changes

Only an admin can change a ticket's price or its payment link. Do not change the price while anyone is still awaiting payment at the current price. Change the Stripe Payment Link first, so the new link's price matches the new price in the book, then save the ticket and type the new price to confirm.

## Weekly, and after the event

The book's paid total for the event should equal Stripe's net for that event's Payment Links. List any difference, with the registration code and the Stripe payment, and resolve it before the books close.
