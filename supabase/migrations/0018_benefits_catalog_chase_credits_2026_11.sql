-- 0018_benefits_catalog_chase_credits_2026_11.sql — two United Club Business
-- credits the catalog did not track as money (ADR-027). Catalog only.
--
-- Source: https://creditcards.chase.com/business-credit-cards/united/united-club-business
-- read 2026-11-30 (same page as 0014; these were missed there).
--
--   instacart_credit    "two (2) $10 credits in your Instacart account each
--                       month you have an active Instacart+ membership after
--                       you activate your complimentary Chase Instacart+
--                       membership" ... "will not roll over"; "Limit 1 credit
--                       per order"; benefits end 12/31/2027. Tracked as $20 a
--                       month; needs the membership activated (enrollment).
--   avis_travel_credit  "$50 in United TravelBank cash on your first eligible
--                       Avis or Budget purchase and $50 ... on your second",
--                       booked directly through MileagePlus Travel and paid
--                       with the card, "up to a maximum accumulation of $100
--                       annually"; annual = account-open date to the first
--                       statement after each anniversary. Paid as TravelBank
--                       cash, not a statement credit. Tracked per card year
--                       (GenieSphere ends it on the anniversary, as for the
--                       other Chase card-year credits).
--
-- The existing instacart (Instacart+ membership) and rental_car (Avis
-- President's Club) entries stay: they describe the memberships, these the
-- money. New keys start at version 1, verified.

begin;

insert into public.benefits_catalog_versions
  (product_id, benefit_key, version, effective_from, effective_to, title, kind, cap_cents, currency, cadence,
   enrollment_required, eligibility, terms_summary, source_url, verified_on, verification)
select c.id, v.benefit_key, 1, date '2026-11-30', v.effective_to::date, v.title, 'credit', v.cap_cents, 'USD', v.cadence,
       v.enrollment_required, v.eligibility, v.terms_summary,
       'https://creditcards.chase.com/business-credit-cards/united/united-club-business', date '2026-11-30', 'verified'
  from public.benefits_card_catalog c
  join (values
    ('instacart_credit', 'Instacart credits', 2000, 'month', true,
     'Two $10 credits a month in your Instacart account while your complimentary Chase Instacart+ membership is active (activate at instacart.com/p/chase-united). One credit per order, $10 minimum; unused credits do not roll over. Ends 12/31/2027.',
     'Two $10 Instacart credits each month, up to $240 a year.', '2028-01-01'),
    ('avis_travel_credit', 'Avis or Budget travel credit', 10000, 'card_year', false,
     '$50 in United TravelBank cash for each of your first two Avis or Budget rentals each card year, booked directly through MileagePlus Travel and paid with the card. Posts to your MileagePlus account, not your statement. Chase''s year runs to the first statement after each anniversary; GenieSphere ends it on the anniversary.',
     'Up to $100 in United TravelBank cash each anniversary year.', null)
  ) as v(benefit_key, title, cap_cents, cadence, enrollment_required, eligibility, terms_summary, effective_to)
    on true
 where c.product_key = 'chase_united_club_business_us'
on conflict (product_id, benefit_key, version) do nothing;

commit;
