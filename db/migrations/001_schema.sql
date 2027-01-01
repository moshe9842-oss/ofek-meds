-- Ofek meds / kardex schema. Mirrors the Google Sheet tabs.
-- Dates and times stay TEXT so values such as 01/12/26 and 06:30 are stored exactly as typed.
-- Sensitive clinical rows are deactivated (removed), never hard-deleted by the application.

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- בתים
CREATE TABLE IF NOT EXISTS houses (
  id TEXT PRIMARY KEY,
  framework TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  logo TEXT NOT NULL DEFAULT '',
  date_text TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT houses_id_nonempty CHECK (length(trim(id)) > 0),
  CONSTRAINT houses_name_nonempty CHECK (length(trim(name)) > 0)
);

-- דיירים
CREATE TABLE IF NOT EXISTS residents (
  id TEXT PRIMARY KEY,
  house_id TEXT NOT NULL REFERENCES houses(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  id_number TEXT NOT NULL DEFAULT '',
  birth_date TEXT NOT NULL DEFAULT '',
  cardex_date TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  health_fund TEXT NOT NULL DEFAULT '',
  received_date TEXT NOT NULL DEFAULT '',
  CONSTRAINT residents_id_nonempty CHECK (length(trim(id)) > 0),
  CONSTRAINT residents_name_nonempty CHECK (length(trim(name)) > 0),
  CONSTRAINT residents_version_positive CHECK (version >= 1)
);

CREATE INDEX IF NOT EXISTS residents_house_id_idx ON residents (house_id);
CREATE INDEX IF NOT EXISTS residents_id_number_idx ON residents (id_number);

-- תרופות
CREATE TABLE IF NOT EXISTS medications (
  id TEXT PRIMARY KEY,
  resident_id TEXT NOT NULL REFERENCES residents(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  part_of_day TEXT NOT NULL DEFAULT '',
  time_text TEXT NOT NULL DEFAULT '',
  drug TEXT NOT NULL DEFAULT '',
  dose TEXT NOT NULL DEFAULT '',
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT medications_id_nonempty CHECK (length(trim(id)) > 0)
);

CREATE INDEX IF NOT EXISTS medications_resident_id_idx ON medications (resident_id);

-- הערות (kind = sos | note)
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  resident_id TEXT NOT NULL REFERENCES residents(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT notes_id_nonempty CHECK (length(trim(id)) > 0),
  CONSTRAINT notes_kind_allowed CHECK (kind IN ('sos', 'note'))
);

CREATE INDEX IF NOT EXISTS notes_resident_id_idx ON notes (resident_id);

-- מלאי
CREATE TABLE IF NOT EXISTS stock (
  med_id TEXT PRIMARY KEY REFERENCES medications(id),
  resident_id TEXT NOT NULL REFERENCES residents(id),
  quantity TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '',
  threshold TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  removed BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS stock_resident_id_idx ON stock (resident_id);

-- מרשמים
CREATE TABLE IF NOT EXISTS prescriptions (
  med_id TEXT PRIMARY KEY REFERENCES medications(id),
  resident_id TEXT NOT NULL REFERENCES residents(id),
  drug TEXT NOT NULL DEFAULT '',
  cycle TEXT NOT NULL DEFAULT '',
  last_received TEXT NOT NULL DEFAULT '',
  next_due TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  history_json TEXT NOT NULL DEFAULT '[]',
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT prescriptions_cycle_allowed CHECK (cycle IN ('', '30d', '3m', '30 יום', '3 חודשים'))
);

CREATE INDEX IF NOT EXISTS prescriptions_resident_id_idx ON prescriptions (resident_id);

-- הרשאות: a user who is not listed sees nothing.
CREATE TABLE IF NOT EXISTS permissions (
  email TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  houses TEXT NOT NULL DEFAULT '',
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT permissions_email_nonempty CHECK (length(trim(email)) > 0),
  CONSTRAINT permissions_role_allowed CHECK (role IN ('עריכה', 'צפייה', 'צפיה'))
);

-- טפסים חתומים (metadata only; PDF bytes stay in SharePoint)
CREATE TABLE IF NOT EXISTS signed_forms (
  id TEXT PRIMARY KEY,
  resident_id TEXT NOT NULL REFERENCES residents(id),
  house_id TEXT NOT NULL REFERENCES houses(id),
  house_name TEXT NOT NULL DEFAULT '',
  visit_date TEXT NOT NULL,
  sharepoint_item_id TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  sharepoint_site_id TEXT NOT NULL DEFAULT '',
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT signed_forms_id_nonempty CHECK (length(trim(id)) > 0)
);

CREATE INDEX IF NOT EXISTS signed_forms_resident_id_idx ON signed_forms (resident_id);

-- יומן שינויים: append-only
CREATE TABLE IF NOT EXISTS change_log (
  id BIGSERIAL PRIMARY KEY,
  at_text TEXT NOT NULL,
  actor TEXT NOT NULL,
  house_name TEXT NOT NULL DEFAULT '',
  resident_name TEXT NOT NULL DEFAULT '',
  item TEXT NOT NULL DEFAULT '',
  field TEXT NOT NULL DEFAULT '',
  old_value TEXT NOT NULL DEFAULT '',
  new_value TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS change_log_recorded_at_idx ON change_log (recorded_at DESC);

-- גישה: append-only access log, kept at least 24 months
CREATE TABLE IF NOT EXISTS access_log (
  id BIGSERIAL PRIMARY KEY,
  at_text TEXT NOT NULL,
  actor TEXT NOT NULL,
  result TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT '',
  allowed BOOLEAN NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS access_log_recorded_at_idx ON access_log (recorded_at DESC);

CREATE OR REPLACE FUNCTION forbid_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit and access logs are append-only';
END;
$$;

DROP TRIGGER IF EXISTS change_log_immutable ON change_log;
CREATE TRIGGER change_log_immutable
  BEFORE UPDATE OR DELETE ON change_log
  FOR EACH ROW EXECUTE PROCEDURE forbid_log_mutation();

DROP TRIGGER IF EXISTS access_log_immutable ON access_log;
CREATE TRIGGER access_log_immutable
  BEFORE UPDATE OR DELETE ON access_log
  FOR EACH ROW EXECUTE PROCEDURE forbid_log_mutation();

-- Application role is not the table owner, so RLS applies.
ALTER TABLE houses ENABLE ROW LEVEL SECURITY;
ALTER TABLE residents ENABLE ROW LEVEL SECURITY;
ALTER TABLE medications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE prescriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE signed_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_log ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_email()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT lower(trim(current_setting('app.email', true)));
$$;

CREATE OR REPLACE FUNCTION app_is_owner()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
  SELECT current_setting('app.is_owner', true) = '1';
$$;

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

DROP POLICY IF EXISTS houses_select ON houses;
CREATE POLICY houses_select ON houses
  FOR SELECT USING (app_house_allowed(id) OR app_is_owner());
DROP POLICY IF EXISTS houses_write ON houses;
CREATE POLICY houses_write ON houses
  FOR ALL USING (app_is_owner()) WITH CHECK (app_is_owner());

DROP POLICY IF EXISTS residents_all ON residents;
CREATE POLICY residents_all ON residents
  FOR ALL USING (app_house_allowed(house_id)) WITH CHECK (app_house_allowed(house_id));

DROP POLICY IF EXISTS medications_all ON medications;
CREATE POLICY medications_all ON medications
  FOR ALL USING (
    EXISTS (SELECT 1 FROM residents r WHERE r.id = medications.resident_id AND app_house_allowed(r.house_id))
  ) WITH CHECK (
    EXISTS (SELECT 1 FROM residents r WHERE r.id = medications.resident_id AND app_house_allowed(r.house_id))
  );

DROP POLICY IF EXISTS notes_all ON notes;
CREATE POLICY notes_all ON notes
  FOR ALL USING (
    EXISTS (SELECT 1 FROM residents r WHERE r.id = notes.resident_id AND app_house_allowed(r.house_id))
  ) WITH CHECK (
    EXISTS (SELECT 1 FROM residents r WHERE r.id = notes.resident_id AND app_house_allowed(r.house_id))
  );

DROP POLICY IF EXISTS stock_all ON stock;
CREATE POLICY stock_all ON stock
  FOR ALL USING (
    EXISTS (SELECT 1 FROM residents r WHERE r.id = stock.resident_id AND app_house_allowed(r.house_id))
  ) WITH CHECK (
    EXISTS (SELECT 1 FROM residents r WHERE r.id = stock.resident_id AND app_house_allowed(r.house_id))
  );

DROP POLICY IF EXISTS prescriptions_all ON prescriptions;
CREATE POLICY prescriptions_all ON prescriptions
  FOR ALL USING (
    EXISTS (SELECT 1 FROM residents r WHERE r.id = prescriptions.resident_id AND app_house_allowed(r.house_id))
  ) WITH CHECK (
    EXISTS (SELECT 1 FROM residents r WHERE r.id = prescriptions.resident_id AND app_house_allowed(r.house_id))
  );

DROP POLICY IF EXISTS signed_forms_all ON signed_forms;
CREATE POLICY signed_forms_all ON signed_forms
  FOR ALL USING (app_house_allowed(house_id)) WITH CHECK (app_house_allowed(house_id));

DROP POLICY IF EXISTS permissions_select ON permissions;
CREATE POLICY permissions_select ON permissions
  FOR SELECT USING (app_is_owner() OR lower(email) = app_email());
DROP POLICY IF EXISTS permissions_write ON permissions;
CREATE POLICY permissions_write ON permissions
  FOR ALL USING (app_is_owner()) WITH CHECK (app_is_owner());

DROP POLICY IF EXISTS change_log_select ON change_log;
CREATE POLICY change_log_select ON change_log
  FOR SELECT USING (
    app_is_owner()
    OR house_name = ''
    OR EXISTS (
      SELECT 1 FROM houses h
       WHERE h.name = change_log.house_name
         AND app_house_allowed(h.id)
    )
  );
DROP POLICY IF EXISTS change_log_insert ON change_log;
CREATE POLICY change_log_insert ON change_log
  FOR INSERT WITH CHECK (app_email() <> '' OR app_is_owner());

DROP POLICY IF EXISTS access_log_select ON access_log;
CREATE POLICY access_log_select ON access_log
  FOR SELECT USING (app_is_owner());
DROP POLICY IF EXISTS access_log_insert ON access_log;
CREATE POLICY access_log_insert ON access_log
  FOR INSERT WITH CHECK (true);
