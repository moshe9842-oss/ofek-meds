-- app_house_allowed reads houses and permissions. Those tables have RLS policies
-- that call app_house_allowed, which recursed until stack overflow.
-- SECURITY DEFINER lets the lookup run as the function owner and skip RLS.
CREATE OR REPLACE FUNCTION app_house_allowed(hid TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  houses_cell TEXT;
  role_cell TEXT;
  part TEXT;
  n TEXT;
BEGIN
  IF app_is_owner() THEN
    RETURN TRUE;
  END IF;
  IF app_email() IS NULL OR app_email() = '' THEN
    RETURN FALSE;
  END IF;
  SELECT p.houses, p.role INTO houses_cell, role_cell
    FROM permissions p
   WHERE lower(p.email) = app_email()
     AND p.removed = FALSE;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;
  houses_cell := trim(both FROM coalesce(houses_cell, ''));
  IF houses_cell = '' THEN
    RETURN FALSE;
  END IF;
  IF lower(houses_cell) = lower('הכל') THEN
    RETURN TRUE;
  END IF;
  FOREACH part IN ARRAY regexp_split_to_array(houses_cell, '[,،;]')
  LOOP
    n := lower(trim(both FROM part));
    IF n = '' THEN
      CONTINUE;
    END IF;
    IF n = lower('הכל') THEN
      RETURN TRUE;
    END IF;
    IF EXISTS (
      SELECT 1 FROM houses h
       WHERE h.id = hid
         AND (
           lower(h.id) = n
           OR lower(h.name) = n
           OR lower(h.framework) = n
         )
    ) THEN
      RETURN TRUE;
    END IF;
  END LOOP;
  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION app_house_allowed(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_house_allowed(TEXT) TO ofek_app;
