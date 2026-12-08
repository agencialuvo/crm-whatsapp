-- Una venta da a lo sumo UN sello vigente (`earned`). Al retirar un sello, `sale_id` pasa a NULL, así que esas filas no cuentan.
-- ANTES de aplicar, verifica en SOLO LECTURA que no haya duplicados (debe devolver 0 filas; si devuelve alguna, esta migración falla):
--   select organization_id, sale_id, count(*) from loyalty_transaction
--   where type = 'earned' and sale_id is not null group by 1, 2 having count(*) > 1;
-- Si hubiera duplicados, resuélvelos a mano (revisando cada tarjeta) antes de aplicar; la migración no borra ni modifica datos.
CREATE UNIQUE INDEX "loyalty_transaction_sale_earned_uq" ON "loyalty_transaction" USING btree ("sale_id") WHERE "loyalty_transaction"."type" = 'earned' and "loyalty_transaction"."sale_id" is not null;