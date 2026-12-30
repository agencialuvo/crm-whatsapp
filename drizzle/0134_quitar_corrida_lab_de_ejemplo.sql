-- El negocio demo (ferretería) sembraba una corrida de Laboratorio de ejemplo (puntaje 83, conversaciones sobre taladros).
-- El seed ya no la crea; esto quita la que hayan dejado las cuentas que cargaron la demo. Acotada a esa firma exacta:
-- puntaje 83, terminada y con el caso de ejemplo del taladro Truper. Las corridas reales no se tocan.
-- Los casos se borran solos (ON DELETE cascade). Idempotente: sin coincidencias no hace nada.
DELETE FROM "agent_test_run" r
WHERE r."score" = 83
  AND r."status" = 'done'
  AND EXISTS (
    SELECT 1 FROM "agent_test_case" c
    WHERE c."run_id" = r."id"
      AND c."persona" = 'comprador_decidido'
      AND c."transcript"::text LIKE '%Truper 20V en $1,899 MXN%'
  );
