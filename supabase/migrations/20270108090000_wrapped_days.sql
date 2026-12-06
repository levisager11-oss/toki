-- Toki Wrapped: the days played before Toki counted per month.
--
-- Days per game were only counted for a short while, so the months put together from the old
-- totals (20270107090000_wrapped.sql) showed far too few "days played": 24 hours in a month on
-- 3 days. Every day with an achievement, a best score, or a first or last day of a game is a day
-- played; where that makes more days than the estimate, it counts.
with seen as (
  select user_id, unlocked_at::date as day from public.achievement_unlocks
  union select user_id, achieved_at::date from public.game_scores
  union select user_id, first_day from public.playtime where first_day is not null
  union select user_id, coalesce(last_day, last_at::date) from public.playtime where seconds > 0
), per as (
  select user_id, date_trunc('month', day)::date as month, count(*)::integer as days from seen group by 1, 2
)
update public.player_months m set days = per.days
from per
where per.user_id = m.user_id and per.month = m.month and m.seconds > 0 and per.days > m.days;

-- The same per game, for "on 12 days" next to a top game.
with seen as (
  select user_id, game_id, unlocked_at::date as day from public.achievement_unlocks
  union select user_id, game_id, achieved_at::date from public.game_scores
  union select user_id, game_id, first_day from public.playtime where first_day is not null
  union select user_id, game_id, coalesce(last_day, last_at::date) from public.playtime where seconds > 0
), per as (
  select user_id, game_id, date_trunc('month', day)::date as month, count(*)::integer as days from seen group by 1, 2, 3
)
update public.play_months m set days = per.days
from per
where per.user_id = m.user_id and per.game_id = m.game_id and per.month = m.month and per.days > m.days;
