-- ============================================================================
-- 소감문 안내 마감일(화면 표시용) 분리   Supabase 프로젝트: ppgthptyjjrcmkeearfx   멱등
--   essay_deadline  : 실제 접수 마감 (지나면 제출·수정이 막힌다)
--   notice_deadline : 화면에 안내하는 마감. NULL 이거나 접수 마감보다 늦으면 essay_deadline 을 보여 준다.
-- ============================================================================
alter table public.gift_config add column if not exists notice_deadline date;
