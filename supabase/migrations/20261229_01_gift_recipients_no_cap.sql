-- ============================================================================
-- 기념품(소감문) 대상자 선정 인원 상한 해제
--   Supabase 프로젝트: ppgthptyjjrcmkeearfx   멱등: 여러 번 실행해도 결과가 같다.
--
--   gift_allocations.quantity 는 "계획 수량" 표시용으로만 남고 선정을 막지 않는다.
--   그대로 유지: 해당 기관 스탬프 보유자만 선정, 한 청소년은 한 번만 선정(UNIQUE).
-- ============================================================================

begin;

create or replace function public.gift_recipients_guard()
returns trigger language plpgsql as $$
begin
  if not exists (select 1 from stamp_records s
                 where s.participant_id = new.participant_id and s.center_id = new.center_id) then
    raise exception '해당 기관에서 스탬프를 받은 참가자만 선정할 수 있습니다';
  end if;
  return new;
end $$;

-- 선정 인원이 수량보다 많을 수 있으므로 "선정 인원보다 적게 못 줄임" 검사도 뺀다.
create or replace function public.gift_allocations_guard()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

commit;
