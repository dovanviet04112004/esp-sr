-- Search matches folded text so "phong" finds "Phòng" (KEHOACH 10.12).
-- unaccent is STABLE and cannot sit in an index; this wrapper names its dictionary and is IMMUTABLE.
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE OR REPLACE FUNCTION f_unaccent(text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
    AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;
