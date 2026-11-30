-- 0017_benefits_catalog_enrollment_2026_11.sql — enrollment gaps (ADR-027)
--
-- Apply after 0014. Catalog only: no user data is touched.
--
-- 0014 left enrollment_required unknown (null) on five benefits, so the
-- Benefits page asked "Check whether ... needs enrollment" for each one.
-- Re-read 2026-11-30 from the same official pages:
--
--   Amex Platinum  https://www.americanexpress.com/us/credit-cards/card/platinum/
--     The page marks every benefit that needs enrollment ("Enrollment
--     required": Resy, digital entertainment, lululemon, Priority Pass;
--     "eligible to enroll": Hilton Gold). It marks none on these four and
--     says how each is earned instead:
--       uber_one      statement credit after you buy an auto-renewing Uber One
--                     membership (with the Card)
--       hotel_credit  prepaid Fine Hotels + Resorts / The Hotel Collection
--                     bookings through American Express Travel with the Card
--       walmart_plus  one auto-renewing monthly Walmart+ membership paid with
--                     the Card
--       clear_plus    an auto-renewing CLEAR+ membership paid with the Card
--     Amex's separate benefit-terms pages were not readable here, so these
--     rest on the product page's own labelling; the eligibility note says so.
--
--   Chase United Club Business
--     https://creditcards.chase.com/business-credit-cards/united/united-club-business
--       united_club   "Please allow 2 weeks after account open date for the
--                     United Club card membership to activate": automatic.
--
-- Each becomes version 3 (same terms, enrollment_required = false). Version 2
-- stays as history; the engine uses the highest version in effect.

begin;

insert into public.benefits_catalog_versions
  (product_id, benefit_key, version, effective_from, effective_to, title, kind, cap_cents, currency, cadence,
   enrollment_required, eligibility, terms_summary, source_url, verified_on, verification)
select v.product_id, v.benefit_key, 3, date '2026-11-30', v.effective_to, v.title, v.kind, v.cap_cents, v.currency, v.cadence,
       false,
       left(v.eligibility || ' ' || n.note, 400),
       v.terms_summary, v.source_url, date '2026-11-30', 'verified'
  from public.benefits_catalog_versions v
  join public.benefits_card_catalog c on c.id = v.product_id
  join (values
    ('amex_platinum_us', 'uber_one', 'No enrollment step: the product page lists none and credits the membership bought with the Card.'),
    ('amex_platinum_us', 'hotel_credit', 'No enrollment step: the product page lists none; the credit follows eligible bookings with the Card.'),
    ('amex_platinum_us', 'walmart_plus', 'No enrollment step: the product page lists none and credits the membership paid with the Card.'),
    ('amex_platinum_us', 'clear_plus', 'No enrollment step: the product page lists none and credits the membership paid with the Card.'),
    ('chase_united_club_business_us', 'united_club', 'Activates automatically about 2 weeks after the account opens.')
  ) as n(product_key, benefit_key, note) on n.product_key = c.product_key and n.benefit_key = v.benefit_key
 where v.version = 2
on conflict (product_id, benefit_key, version) do nothing;

commit;
