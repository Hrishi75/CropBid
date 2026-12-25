-- The exact spot of a door, saved once by whoever lives there and copied onto
-- each household order. Empty on every row before this, and on any address
-- whose owner skipped it: the typed address is still what an order needs.
ALTER TABLE "Address" ADD COLUMN "lat" DOUBLE PRECISION,
                      ADD COLUMN "lng" DOUBLE PRECISION;

ALTER TABLE "RetailOrder" ADD COLUMN "deliveryLat" DOUBLE PRECISION,
                          ADD COLUMN "deliveryLng" DOUBLE PRECISION;
