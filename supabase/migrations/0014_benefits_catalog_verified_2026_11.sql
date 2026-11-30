-- 0014_benefits_catalog_verified_2026_11.sql — verified catalog terms (ADR-027)
--
-- Apply after 0013. Catalog only: no user data is touched.
--
-- Source: the issuers' official product pages, read 2026-11-30:
--   Amex  https://www.americanexpress.com/us/credit-cards/card/platinum/
--         (page states "As of 08/2026"; advertised annual fee $895)
--   Chase https://creditcards.chase.com/business-credit-cards/united/united-club-business
--         (advertised annual fee $695)
-- Detailed benefit-terms pages and united.com were not read; anything those
-- pages alone define (guest rules beyond the Chase page, issuer time zone,
-- exclusions) stays in eligibility notes or unverified.
--
-- Each verified benefit is a new version (2). Version 1 (0013, unverified
-- names) stays as history and stops being current from 2026-11-30.
-- Benefits not confirmed on these pages keep only their unverified v1 row.
-- Two calendar quirks are split into a monthly credit plus a December-only
-- yearly extra, so every period keeps one fixed allowance:
--   Uber Cash $15 monthly + $20 extra in December;
--   United rideshare $12 monthly (Jan–Nov) and $18 in December.
-- United "annual" credits run from the account-open date to the first
-- statement after each anniversary; GenieSphere's card year ends on the
-- anniversary itself, which the eligibility note says.

begin;

with src as (
  select * from (values
    -- product_key, key, title, kind, cap_cents, cadence, enrollment_required, eligibility, terms_summary, effective_to
    ('amex_platinum_us', 'uber_cash', 'Uber Cash', 'credit', 1500, 'month', false,
     'Add the Platinum Card to your Uber account and select an Amex Card for U.S. rides and orders.',
     '$15 in Uber Cash each month (up to $200 a year with the December extra).', null),
    ('amex_platinum_us', 'uber_cash_december', 'Uber Cash December extra', 'credit', 2000, 'calendar_year', false,
     'December only, on top of the monthly $15.', 'Bonus $20 in Uber Cash in December.', null),
    ('amex_platinum_us', 'uber_one', 'Uber One credit', 'credit', 12000, 'calendar_year', null,
     'After you buy an auto-renewing Uber One membership with the Card.', 'Up to $120 in statement credits per calendar year.', null),
    ('amex_platinum_us', 'digital_entertainment', 'Digital entertainment credit', 'credit', 2500, 'month', true,
     'Eligible purchases at participating partners.', 'Up to $25 in statement credits each month ($300 a year).', null),
    ('amex_platinum_us', 'hotel_credit', 'Hotel credit', 'credit', 30000, 'half_year', null,
     'Prepaid Fine Hotels + Resorts or The Hotel Collection bookings through American Express Travel with the Platinum Card. From January 1, 2027, Fine Hotels + Resorts bookings need a two-night minimum stay.',
     'Up to $300 in statement credits semi-annually, up to $600 per calendar year.', null),
    ('amex_platinum_us', 'airline_incidental', 'Airline fee credit', 'credit', 20000, 'calendar_year', true,
     'Select one qualifying airline; incidental fees (e.g. checked bags, in-flight refreshments) charged by that airline to the Card.',
     'Up to $200 in statement credits per calendar year.', null),
    ('amex_platinum_us', 'resy', 'Resy credit', 'credit', 10000, 'quarter', true,
     'Eligible purchases with Resy, including dining at qualifying U.S. Resy restaurants.', 'Up to $100 in statement credits each quarter ($400 a year).', null),
    ('amex_platinum_us', 'lululemon', 'lululemon credit', 'credit', 7500, 'quarter', true,
     'U.S. lululemon retail stores (excluding outlets) and lululemon.com.', 'Up to $75 in statement credits each quarter ($300 a year).', null),
    ('amex_platinum_us', 'walmart_plus', 'Walmart+ credit', 'credit', null, 'month', null,
     'One monthly Walmart+ membership (auto-renewing) paid with the Platinum Card. Up to $12.95 plus applicable taxes each month: enter your own monthly amount.',
     'Statement credit for one monthly Walmart+ membership (up to $155 a year).', null),
    ('amex_platinum_us', 'clear_plus', 'CLEAR+ credit', 'credit', 21900, 'calendar_year', null,
     'CLEAR+ membership (auto-renewing) paid with an eligible American Express Card, excluding taxes and fees.',
     'Up to $219 in statement credits per calendar year.', null),
    ('amex_platinum_us', 'lounge_access', 'Airport lounge access', 'access', null, 'none', true,
     'Centurion Lounges; 10 complimentary Delta Sky Club visits when flying an eligible Delta flight; Priority Pass membership (enrollment required); select partner lounges.',
     'The Global Lounge Collection.', null),
    ('amex_platinum_us', 'hotel_status', 'Hilton Honors Gold status', 'status', null, 'none', true,
     'Platinum Card Members are eligible to enroll in complimentary Hilton Honors Gold status.', 'Complimentary status after enrollment.', null),

    ('chase_united_club_business_us', 'united_club', 'United Club membership', 'access', null, 'none', null,
     'Unlimited United Club access for you and a guest, per the Chase product page. Authorized users do not get their own membership.',
     'United Club membership with the card.', null),
    ('chase_united_club_business_us', 'rideshare', 'Rideshare credit', 'credit', 1200, 'month', true,
     'Rideshare purchases paid with the card. Yearly opt-in is required. December is $18: the extra $6 is tracked separately.',
     'Up to $12 back each month January–November ($150 a year with December).', null),
    ('chase_united_club_business_us', 'rideshare_december', 'Rideshare December extra', 'credit', 600, 'calendar_year', true,
     'December only, on top of the monthly $12 (December total $18). Same yearly opt-in.', 'Extra $6 in December.', null),
    ('chase_united_club_business_us', 'instacart', 'Instacart+ membership', 'membership', null, 'one_time', true,
     'Activate the complimentary Chase Instacart+ membership at instacart.com/p/chase-united. Benefits end 12/31/2027.',
     'Complimentary Instacart+ membership through 12/31/2027.', '2028-01-01'),
    ('chase_united_club_business_us', 'travel_credits', 'FareLock credit', 'credit', 5000, 'card_year', false,
     'FareLock purchases for flights operated by United or United Express. Chase''s year runs from the account-open date to the first statement after each anniversary; GenieSphere ends it on the anniversary.',
     'Up to $50 back each anniversary year.', null),
    ('chase_united_club_business_us', 'hotel_benefits', 'Renowned Hotels and Resorts credit', 'credit', 20000, 'card_year', false,
     'Book and prepay directly through Renowned Hotels and Resorts for United Cardmembers with the card. Chase''s year runs to the first statement after each anniversary; GenieSphere ends it on the anniversary.',
     'Up to $200 in statement credits annually.', null),
    ('chase_united_club_business_us', 'jsx', 'JSX credit', 'credit', 20000, 'card_year', false,
     'Flights booked directly with JSX using the card. Chase''s year runs to the first statement after each anniversary; GenieSphere ends it on the anniversary.',
     'Up to $200 back each anniversary year.', null),
    ('chase_united_club_business_us', 'rental_car', 'Avis President''s Club membership', 'membership', null, 'none', true,
     'Primary cardmember enrolls at united.com/AvisChaseBenefit.', 'Avis President''s Club membership.', null),
    ('chase_united_club_business_us', 'checked_bags', 'Free checked bags', 'access', null, 'per_trip', false,
     'First and second standard checked bags free for the primary cardmember and one traveling companion on the same reservation.',
     'Free first and second checked bags.', null),
    ('chase_united_club_business_us', 'premier_access', 'Premier Access', 'access', null, 'none', false,
     'Priority check-in, security screening, boarding and baggage handling where available.', 'Premier Access travel services.', null),
    ('chase_united_club_business_us', 'pqp_milestones', 'Premier qualifying points from spend', 'other', null, 'none', false,
     '1 PQP for every $15 in net purchases (including authorized users), up to 28,000 PQP per calendar year. Tracking spend is a later phase.',
     'Up to 28,000 PQP per year from card spend.', null)
  ) as v(product_key, benefit_key, title, kind, cap_cents, cadence, enrollment_required, eligibility, terms_summary, effective_to)
),
url as (
  select 'amex_platinum_us' as product_key, 'https://www.americanexpress.com/us/credit-cards/card/platinum/' as source_url
  union all
  select 'chase_united_club_business_us', 'https://creditcards.chase.com/business-credit-cards/united/united-club-business'
)
insert into public.benefits_catalog_versions
  (product_id, benefit_key, version, effective_from, effective_to, title, kind, cap_cents, currency, cadence,
   enrollment_required, eligibility, terms_summary, source_url, verified_on, verification)
select c.id, s.benefit_key, 2, date '2026-11-30', s.effective_to::date, s.title, s.kind, s.cap_cents, 'USD', s.cadence,
       s.enrollment_required, s.eligibility, s.terms_summary, u.source_url, date '2026-11-30', 'verified'
  from src s
  join public.benefits_card_catalog c on c.product_key = s.product_key
  join url u on u.product_key = s.product_key
on conflict (product_id, benefit_key, version) do nothing;

-- Version 1 of each benefit that now has version 2 stops being current.
update public.benefits_catalog_versions v1
   set effective_to = date '2026-11-30'
  from public.benefits_catalog_versions v2
 where v1.product_id = v2.product_id and v1.benefit_key = v2.benefit_key
   and v1.version = 1 and v2.version = 2 and v1.effective_to is null;

commit;
