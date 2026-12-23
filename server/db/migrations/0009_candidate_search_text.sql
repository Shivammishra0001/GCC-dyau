-- Talent Data Bank: keyword search must also cover extracted experience, education, certifications and the CV text
-- itself, not only the master-row columns. `search_text` is rebuilt by the processing pipeline's index stage.
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS search_text text;

CREATE OR REPLACE FUNCTION candidates_before_write() RETURNS trigger AS $$
BEGIN
  IF NEW.reference IS NULL THEN
    NEW.reference := 'GCC-CAN-' || lpad(nextval('candidate_reference_seq')::text, 6, '0');
  END IF;
  NEW.phone_normalized := NULLIF(regexp_replace(coalesce(NEW.phone, ''), '[^0-9+]', '', 'g'), '');
  NEW.search_tsv :=
    setweight(to_tsvector('simple',  coalesce(NEW.full_name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(NEW.headline, '') || ' ' || coalesce(NEW.current_designation, '') || ' ' || coalesce(NEW.current_company, '')), 'B') ||
    setweight(to_tsvector('simple',  array_to_string(NEW.skills, ' ') || ' ' || array_to_string(NEW.industries, ' ')), 'B') ||
    setweight(to_tsvector('english', coalesce(NEW.professional_summary, '') || ' ' || coalesce(NEW.experience, '')), 'C') ||
    setweight(to_tsvector('simple',  coalesce(NEW.location, '') || ' ' || coalesce(NEW.city, '') || ' ' || coalesce(NEW.country, '') || ' ' || coalesce(NEW.preferred_location, '')), 'C') ||
    setweight(to_tsvector('english', left(coalesce(NEW.search_text, ''), 200000)), 'D');
  RETURN NEW;
END $$ LANGUAGE plpgsql;
