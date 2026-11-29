-- Migration: 20261129010000_kani_update_service_prices_20261129.sql
-- Actualización comercial de valores de servicios:
--   - Corte / Corte de cabello: $28.000
--   - Corte y barba / Corte + barba: $33.000
--   - Barba: $15.000
--   - Franco unificado con los valores generales ($28.000 / $33.000 / $15.000)

BEGIN;

-- 1. Actualizar tabla base public.services
UPDATE public.services
SET price_ars = CASE
  WHEN name IN ('Corte', 'Corte de cabello') THEN 28000
  WHEN name IN ('Corte y barba', 'Corte + barba', 'Corte + Barba') THEN 33000
  WHEN name = 'Barba' THEN 15000
  ELSE price_ars
END
WHERE name IN ('Corte', 'Corte de cabello', 'Corte y barba', 'Corte + barba', 'Corte + Barba', 'Barba');

-- 2. Unificar precios por barbero (Franco) con los valores generales
INSERT INTO public.barber_service_prices (barber_id, service_id, price_ars, active)
SELECT
  b.id,
  s.id,
  CASE
    WHEN s.name IN ('Corte', 'Corte de cabello') THEN 28000
    WHEN s.name IN ('Corte y barba', 'Corte + barba', 'Corte + Barba') THEN 33000
    WHEN s.name = 'Barba' THEN 15000
    ELSE s.price_ars
  END AS price_ars,
  true
FROM public.barbers b
CROSS JOIN public.services s
WHERE b.name = 'Franco'
  AND s.name IN ('Corte', 'Corte de cabello', 'Corte y barba', 'Corte + barba', 'Corte + Barba', 'Barba')
ON CONFLICT (barber_id, service_id) DO UPDATE
SET price_ars = EXCLUDED.price_ars,
    active = true,
    updated_at = now();

-- 3. Actualizar fallback en get_effective_service_price
CREATE OR REPLACE FUNCTION public.get_effective_service_price(
  p_barber_id uuid,
  p_service_id uuid
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_price integer;
BEGIN
  SELECT bsp.price_ars INTO v_price
  FROM public.barber_service_prices bsp
  WHERE bsp.barber_id = p_barber_id
    AND bsp.service_id = p_service_id
    AND bsp.active = true;

  IF v_price IS NOT NULL THEN
    RETURN v_price;
  END IF;

  SELECT s.price_ars INTO v_price
  FROM public.services s
  WHERE s.id = p_service_id;

  RETURN coalesce(v_price, 28000);
END;
$$;

COMMIT;
