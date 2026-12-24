-- The PIN codes CropBid delivers to homes in (services/deliveryArea.service),
-- kept by an admin from here on. A new table nothing running reads yet.
CREATE TABLE "DeliveryPin" (
    "pin" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "area" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryPin_pkey" PRIMARY KEY ("pin")
);

CREATE INDEX "DeliveryPin_city_idx" ON "DeliveryPin"("city");

-- Where the list starts, or the first deploy would serve nobody. Nagpur is
-- every code from 440001 to 440037; the ones with no area have no post office
-- today, but people still write them (440009). An admin takes off what the
-- round does not reach.
INSERT INTO "DeliveryPin" ("pin", "city", "area") VALUES
  ('440001', 'Nagpur', 'Civil Lines, Sadar, GPO'),
  ('440002', 'Nagpur', 'Nagpur City'),
  ('440003', 'Nagpur', 'Ajni, Medical College, Imamwada'),
  ('440004', 'Nagpur', ''),
  ('440005', 'Nagpur', 'Airport'),
  ('440006', 'Nagpur', 'Seminary Hills'),
  ('440007', 'Nagpur', 'Vayusena Nagar'),
  ('440008', 'Nagpur', 'Bagadganj'),
  ('440009', 'Nagpur', ''),
  ('440010', 'Nagpur', 'Shankar Nagar, Gokulpeth, Giripeth, Abhyankar Nagar'),
  ('440011', 'Nagpur', ''),
  ('440012', 'Nagpur', 'Sitabuldi, Dhantoli, Congress Nagar'),
  ('440013', 'Nagpur', 'Katol Road, Borgaon Road'),
  ('440014', 'Nagpur', 'Jaripatka, Bezonbagh'),
  ('440015', 'Nagpur', 'Narendra Nagar, Vivekanand Nagar, Samartha Nagar'),
  ('440016', 'Nagpur', 'MIDC, Industrial Area'),
  ('440017', 'Nagpur', 'Panchsheel Nagar, Dr Ambedkar Marg'),
  ('440018', 'Nagpur', 'Mominpura, Ganjipeth, Mahatma Fule Bazar'),
  ('440019', 'Nagpur', 'CRPF'),
  ('440020', 'Nagpur', 'NEERI'),
  ('440021', 'Nagpur', 'A.D. Project'),
  ('440022', 'Nagpur', 'Laxmi Nagar, Trimurti Nagar, Pratap Nagar, Shraddhanand Peth'),
  ('440023', 'Nagpur', 'Wadi, Dattawadi, and villages to Bazargaon'),
  ('440024', 'Nagpur', 'Hanuman Nagar, Manewada Road, Nandanvan, Ayodhya Nagar, Dighori Naka'),
  ('440025', 'Nagpur', 'Khamla, Ujwal Nagar'),
  ('440026', 'Nagpur', 'Uppalwadi, Khairi'),
  ('440027', 'Nagpur', 'Parvati Nagar, Vishwakarma Nagar'),
  ('440028', 'Nagpur', ''),
  ('440029', 'Nagpur', ''),
  ('440030', 'Nagpur', 'Mankapur, NADT'),
  ('440031', 'Nagpur', ''),
  ('440032', 'Nagpur', 'Mahal'),
  ('440033', 'Nagpur', 'University Campus'),
  ('440034', 'Nagpur', 'Mhalgi Nagar, Narsala, Pipla'),
  ('440035', 'Nagpur', 'Kalamna Market, Bhandewadi, Kapsi'),
  ('440036', 'Nagpur', 'Jaitala'),
  ('440037', 'Nagpur', 'Besa Road'),
  ('442001', 'Wardha', 'Wardha, Pipri Meghe, Sawangi Meghe, Nalwadi, and villages around'),
  ('442003', 'Wardha', 'Wardha Ganj, Hindi Nagar, Cotton Market'),
  ('442102', 'Wardha', 'Sevagram, and villages around');
