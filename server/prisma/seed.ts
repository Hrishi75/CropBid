// =============================================================================
// CropBid Database Seed Script
// =============================================================================
//
// THIS FILE POPULATES YOUR DATABASE WITH REALISTIC TEST DATA.
//
// WHY SEED DATA?
// You can't test a marketplace with empty tables. Seed data gives you:
//   - Users to log in as (farmers, buyers, admin)
//   - Listings to browse and bid on
//   - Bids and negotiations to view in the UI
//   - Transactions in various states for testing flows
//
// All test users have password: "password123"
//
// RUN: npx prisma db seed
// =============================================================================

import { saveFreshItems } from '../src/services/fresh.service';
import { RETAIL_CITIES as FRESH_CITIES } from '../src/utils/retailCities';
import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import bcrypt from 'bcryptjs';
import { cropImageFor } from './cropImages';
import { isLocalDatabase } from '../src/utils/seedGuard';
import { EQUIPMENT_DEALERS, EQUIPMENT_CATALOGUE } from './equipmentCatalogue';
import { INPUT_SUPPLIERS, AGRI_INPUT_CATALOGUE } from './agriInputCatalogue';

// Prisma v7 requires a driver adapter for direct database connections.
// PrismaPg connects to PostgreSQL using the `pg` library under the hood.
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter } as any);

// =============================================================================
// Helper: Hash password
// =============================================================================
// bcrypt cost factor 12 ≈ 250ms per hash.
// Slow enough to resist brute-force, fast enough for dev.
async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

// =============================================================================
// Helper: Phone normalization
// =============================================================================
// MUST match normalizePhone() in src/services/auth.service.ts. Phone is the
// primary login identifier and is looked up on its normalized form, so a row
// written with separators ("+91-98765 43210") can never be found by anyone
// typing that same number — password login 401s and phone OTP reports the
// account as new. Real signups normalize on write and the phone_primary_contact
// migration backfilled existing rows; seeded rows have to do it themselves.
function normalizePhone(phone: string): string {
  const trimmed = phone.trim();
  const digits = trimmed.replace(/[^0-9]/g, '');
  return trimmed.startsWith('+') ? `+${digits}` : digits;
}

// =============================================================================
// SEED DATA DEFINITIONS
// =============================================================================

// All test users share this password
const DEFAULT_PASSWORD = 'password123';

// ---------------------------------------------------------------------------
// Where CropBid actually delivers to households
// ---------------------------------------------------------------------------
// Retail runs in Pune and Nagpur, and nowhere else yet. The WHOLESALE market is
// national — a farmer in Amritsar can take a bid from a buyer in Chennai and
// freight a lot between them — but a household order is a few kilos that has to
// be carried across a city the same day or the next morning, and that only
// works where there are people to carry it.
//
// So direct sale is switched on ONLY in these cities. Where homes are actually
// delivered to is utils/retailCities; Pune is here and not there on purpose, so
// that a city with stock and no delivery can be tested.
const RETAIL_CITIES = ['Pune', 'Nagpur'];

// ---------------------------------------------------------------------------
// Indian Farmers (15) — the primary market
// ---------------------------------------------------------------------------
const indianFarmers = [
  { name: 'Rajesh Patel',       email: 'rajesh@cropbid.test',    phone: '+91-9876543210', location: 'Nashik',        state: 'Maharashtra',    farmSize: 12, crops: ['onion', 'tomato', 'grape'],             organic: false, fpo: 'Nashik Farmers FPO',      apmc: 'MH-APMC-2024-1234' },
  { name: 'Gurpreet Singh',     email: 'gurpreet@cropbid.test',  phone: '+91-9876543211', location: 'Amritsar',      state: 'Punjab',         farmSize: 25, crops: ['wheat', 'rice', 'mustard'],             organic: false, fpo: null,                      apmc: 'PB-APMC-2024-5678' },
  { name: 'Lakshmi Devi',       email: 'lakshmi@cropbid.test',   phone: '+91-9876543212', location: 'Lucknow',       state: 'Uttar Pradesh',  farmSize: 8,  crops: ['rice', 'sugarcane', 'potato'],           organic: false, fpo: 'UP Kisan Samiti',         apmc: null },
  { name: 'Venkatesh Reddy',    email: 'venkatesh@cropbid.test', phone: '+91-9876543213', location: 'Bangalore',     state: 'Karnataka',      farmSize: 15, crops: ['coffee', 'turmeric', 'pepper'],          organic: true,  fpo: null,                      apmc: 'KA-APMC-2024-9012',  certBody: 'NPOP' },
  { name: 'Amit Sharma',        email: 'amit@cropbid.test',      phone: '+91-9876543214', location: 'Indore',        state: 'Madhya Pradesh', farmSize: 30, crops: ['soybean', 'wheat', 'chana'],             organic: false, fpo: 'MP Soy Producers FPO',    apmc: 'MP-APMC-2024-3456' },
  { name: 'Priya Kumari',       email: 'priya.kumari@cropbid.test', phone: '+91-9876543215', location: 'Jaipur',        state: 'Rajasthan',      farmSize: 20, crops: ['mustard', 'wheat', 'bajra'],             organic: false, fpo: null,                      apmc: 'RJ-APMC-2024-7890' },
  { name: 'Murugan Subramanian', email: 'murugan@cropbid.test',  phone: '+91-9876543216', location: 'Madurai',       state: 'Tamil Nadu',     farmSize: 6,  crops: ['rice', 'banana', 'turmeric'],            organic: true,  fpo: 'TN Organic Farmers FPO',  apmc: null,                  certBody: 'NPOP' },
  { name: 'Jagdish Mehta',      email: 'jagdish@cropbid.test',   phone: '+91-9876543217', location: 'Ahmedabad',     state: 'Gujarat',        farmSize: 18, crops: ['cotton', 'groundnut', 'castor'],         organic: false, fpo: null,                      apmc: 'GJ-APMC-2024-2345' },
  { name: 'Srinivas Rao',       email: 'srinivas@cropbid.test',  phone: '+91-9876543218', location: 'Vijayawada',    state: 'Andhra Pradesh', farmSize: 10, crops: ['rice', 'cotton', 'chili'],               organic: false, fpo: 'AP Cotton Growers FPO',   apmc: 'AP-APMC-2024-6789' },
  { name: 'Ramesh Reddy',       email: 'ramesh@cropbid.test',    phone: '+91-9876543219', location: 'Hyderabad',     state: 'Telangana',      farmSize: 14, crops: ['rice', 'turmeric', 'cotton'],            organic: false, fpo: null,                      apmc: 'TG-APMC-2024-0123' },
  { name: 'Baldev Singh',       email: 'baldev@cropbid.test',    phone: '+91-9876543220', location: 'Ludhiana',      state: 'Punjab',         farmSize: 35, crops: ['wheat', 'rice', 'potato'],               organic: false, fpo: 'Punjab Grain FPO',        apmc: 'PB-APMC-2024-4567' },
  { name: 'Kavitha Nair',       email: 'kavitha@cropbid.test',   phone: '+91-9876543221', location: 'Kochi',         state: 'Kerala',         farmSize: 5,  crops: ['coconut', 'pepper', 'cardamom'],         organic: true,  fpo: null,                      apmc: null,                  certBody: 'NPOP' },
  { name: 'Deepak Yadav',       email: 'deepak@cropbid.test',    phone: '+91-9876543222', location: 'Nagpur',        state: 'Maharashtra',    farmSize: 22, crops: ['soybean', 'cotton', 'orange'],           organic: false, fpo: 'Vidarbha Growers FPO',    apmc: 'MH-APMC-2024-8901' },
  { name: 'Sunita Patil',       email: 'sunita@cropbid.test',    phone: '+91-9876543223', location: 'Pune',          state: 'Maharashtra',    farmSize: 9,  crops: ['sugarcane', 'onion', 'pomegranate'],     organic: true,  fpo: 'Pune Organic Collective', apmc: 'MH-APMC-2024-5670', certBody: 'NPOP' },
  { name: 'Ravi Kumar',         email: 'ravi@cropbid.test',      phone: '+91-9876543224', location: 'Mysore',        state: 'Karnataka',      farmSize: 11, crops: ['rice', 'ragi', 'coconut'],               organic: false, fpo: null,                      apmc: 'KA-APMC-2024-1230' },
];

// ---------------------------------------------------------------------------
// Global Farmers (5) — showing international reach
// ---------------------------------------------------------------------------
const globalFarmers = [
  { name: 'John Miller',        email: 'john@cropbid.test',      phone: '+1-555-0101',    location: 'Des Moines',    state: 'Iowa',           country: 'USA',       currency: 'USD' as const, farmSize: 200, crops: ['corn', 'soybean'],                organic: false, certBody: null },
  { name: 'Sarah Thompson',     email: 'sarah@cropbid.test',     phone: '+1-555-0102',    location: 'Sacramento',    state: 'California',     country: 'USA',       currency: 'USD' as const, farmSize: 80,  crops: ['almond', 'grape', 'tomato'],     organic: true,  certBody: 'USDA Organic' },
  { name: 'Carlos Silva',       email: 'carlos@cropbid.test',    phone: '+55-11-99999',   location: 'São Paulo',     state: 'São Paulo',      country: 'Brazil',    currency: 'USD' as const, farmSize: 150, crops: ['coffee', 'sugarcane', 'soybean'], organic: false, certBody: null },
  { name: 'James Mwangi',       email: 'james@cropbid.test',     phone: '+254-700-1234',  location: 'Nairobi',       state: 'Central',        country: 'Kenya',     currency: 'USD' as const, farmSize: 40,  crops: ['tea', 'coffee', 'avocado'],      organic: true,  certBody: 'EU Organic' },
  { name: 'Michael O\'Brien',   email: 'michael@cropbid.test',   phone: '+61-400-1234',   location: 'Perth',         state: 'Western Australia', country: 'Australia', currency: 'USD' as const, farmSize: 500, crops: ['wheat', 'barley', 'canola'],     organic: false, certBody: null },
];

// ---------------------------------------------------------------------------
// Indian Buyers (7)
// ---------------------------------------------------------------------------
const indianBuyers = [
  { name: 'Vikram Agarwal',     email: 'vikram@cropbid.test',    phone: '+91-9800000001', location: 'Mumbai',    state: 'Maharashtra',    company: 'Agri Foods Pvt Ltd',     type: 'PROCESSOR'  as const, taxId: '27AABCA1234A1ZA', volume: '5000-10000 tonnes' },
  { name: 'Ananya Iyer',        email: 'ananya@cropbid.test',    phone: '+91-9800000002', location: 'Chennai',   state: 'Tamil Nadu',     company: 'South Spice Exports',    type: 'EXPORTER'   as const, taxId: '33BBCDE5678B2ZB', volume: '2000-5000 tonnes' },
  { name: 'Rohit Gupta',        email: 'rohit@cropbid.test',     phone: '+91-9800000003', location: 'Delhi',     state: 'Delhi',          company: 'Fresh Basket Retail',    type: 'RETAILER'   as const, taxId: '07CDEFG9012C3ZC', volume: '1000-3000 tonnes' },
  { name: 'Neha Kapoor',        email: 'neha@cropbid.test',      phone: '+91-9800000004', location: 'Bangalore', state: 'Karnataka',      company: 'Kapoor Restaurant Chain', type: 'RESTAURANT' as const, taxId: '29DEFGH3456D4ZD', volume: '500-1000 tonnes' },
  { name: 'Suresh Bansal',      email: 'suresh@cropbid.test',    phone: '+91-9800000005', location: 'Delhi',     state: 'Delhi',          company: 'Indian FMCG Corp',       type: 'FMCG'       as const, taxId: '07EFGHI7890E5ZE', volume: '10000-20000 tonnes' },
  { name: 'Meera Joshi',        email: 'meera@cropbid.test',     phone: '+91-9800000006', location: 'Pune',      state: 'Maharashtra',    company: 'Western Agro Processors', type: 'PROCESSOR' as const, taxId: '27FGHIJ1234F6ZF', volume: '3000-7000 tonnes' },
  { name: 'Arjun Malhotra',     email: 'arjun@cropbid.test',     phone: '+91-9800000007', location: 'Kolkata',   state: 'West Bengal',    company: 'Eastern Commodities Ltd', type: 'EXPORTER'  as const, taxId: '19GHIJK5678G7ZG', volume: '4000-8000 tonnes' },
];

// ---------------------------------------------------------------------------
// Global Buyers (3)
// ---------------------------------------------------------------------------
const globalBuyers = [
  { name: 'David Chen',         email: 'david@cropbid.test',     phone: '+1-555-0201',    location: 'Chicago',   state: 'Illinois',       country: 'USA', currency: 'USD' as const, company: 'Global Foods Inc',     type: 'PROCESSOR' as const, taxId: 'EIN-12-3456789', volume: '20000-50000 tonnes' },
  { name: 'Emma Williams',      email: 'emma@cropbid.test',      phone: '+44-20-7890',    location: 'London',    state: 'England',        country: 'UK',  currency: 'GBP' as const, company: 'British Harvest Retail', type: 'RETAILER' as const, taxId: 'GB-123-4567-89', volume: '5000-15000 tonnes' },
  { name: 'Ahmed Al-Rashid',    email: 'ahmed@cropbid.test',     phone: '+971-50-1234',   location: 'Dubai',     state: 'Dubai',          country: 'UAE', currency: 'USD' as const, company: 'Gulf Trading Co',      type: 'EXPORTER'  as const, taxId: 'UAE-TRN-100234', volume: '10000-30000 tonnes' },
];

// ---------------------------------------------------------------------------
// Indian Crop Listings (40) — realistic mandi prices
// ---------------------------------------------------------------------------
interface ListingData {
  crop: string;
  variety: string;
  quantity: number;
  unit: 'KG' | 'QUINTAL' | 'TONNE';
  grade: 'A' | 'B' | 'C';
  minPrice: number;
  maxPrice: number;
  organic: boolean;
  description: string;
}

const indianListings: ListingData[] = [
  // Rice varieties
  { crop: 'Rice',       variety: 'Basmati',       quantity: 200, unit: 'QUINTAL', grade: 'A', minPrice: 3200, maxPrice: 3800, organic: false, description: 'Premium Basmati rice from Punjab, aged 1 year. Long grain, aromatic.' },
  { crop: 'Rice',       variety: 'Sona Masoori',  quantity: 150, unit: 'QUINTAL', grade: 'A', minPrice: 2800, maxPrice: 3200, organic: false, description: 'Sona Masoori rice, lightweight and aromatic. Ideal for daily consumption.' },
  { crop: 'Rice',       variety: 'Basmati',       quantity: 100, unit: 'QUINTAL', grade: 'B', minPrice: 2600, maxPrice: 3000, organic: false, description: 'Standard Basmati rice, good grain length.' },
  { crop: 'Rice',       variety: 'Ponni',         quantity: 80,  unit: 'QUINTAL', grade: 'A', minPrice: 2400, maxPrice: 2800, organic: true,  description: 'Organic Ponni rice from Tamil Nadu. NPOP certified.' },

  // Wheat varieties
  { crop: 'Wheat',      variety: 'Sharbati',      quantity: 300, unit: 'QUINTAL', grade: 'A', minPrice: 2400, maxPrice: 2800, organic: false, description: 'Sharbati wheat from MP, golden color, high protein content.' },
  { crop: 'Wheat',      variety: 'Lok-1',         quantity: 250, unit: 'QUINTAL', grade: 'B', minPrice: 2100, maxPrice: 2500, organic: false, description: 'Lok-1 wheat variety, good for chapati and bread making.' },
  { crop: 'Wheat',      variety: 'HD-2967',       quantity: 400, unit: 'QUINTAL', grade: 'A', minPrice: 2200, maxPrice: 2600, organic: false, description: 'High-yielding wheat variety from Punjab. Excellent for flour.' },
  { crop: 'Wheat',      variety: 'Sharbati',      quantity: 150, unit: 'QUINTAL', grade: 'A', minPrice: 2800, maxPrice: 3200, organic: true,  description: 'Organic Sharbati wheat, stone-ground ready.' },

  // Cotton
  { crop: 'Cotton',     variety: 'Shankar-6',     quantity: 100, unit: 'QUINTAL', grade: 'A', minPrice: 6200, maxPrice: 6800, organic: false, description: 'Shankar-6 cotton, long staple, high quality lint.' },
  { crop: 'Cotton',     variety: 'DCH-32',        quantity: 80,  unit: 'QUINTAL', grade: 'B', minPrice: 5800, maxPrice: 6200, organic: false, description: 'DCH-32 hybrid cotton, good fiber strength.' },
  { crop: 'Cotton',     variety: 'Shankar-6',     quantity: 120, unit: 'QUINTAL', grade: 'A', minPrice: 6000, maxPrice: 6600, organic: false, description: 'Premium cotton from Gujarat, ready for spinning mills.' },

  // Soybean
  { crop: 'Soybean',    variety: 'JS-335',        quantity: 200, unit: 'QUINTAL', grade: 'A', minPrice: 4200, maxPrice: 4800, organic: false, description: 'JS-335 soybean, high oil content (20%). Ideal for oil extraction.' },
  { crop: 'Soybean',    variety: 'JS-9560',       quantity: 150, unit: 'QUINTAL', grade: 'B', minPrice: 3800, maxPrice: 4200, organic: false, description: 'High-yielding soybean variety from central India.' },

  // Sugarcane
  { crop: 'Sugarcane',  variety: 'Co-86032',      quantity: 500, unit: 'TONNE',   grade: 'A', minPrice: 350,  maxPrice: 420,  organic: false, description: 'High-sucrose sugarcane variety, 14% sugar recovery.' },
  { crop: 'Sugarcane',  variety: 'CoM-0265',      quantity: 300, unit: 'TONNE',   grade: 'B', minPrice: 310,  maxPrice: 370,  organic: false, description: 'Early maturing sugarcane, suitable for jaggery production.' },

  // Turmeric
  { crop: 'Turmeric',   variety: 'Salem',         quantity: 50,  unit: 'QUINTAL', grade: 'A', minPrice: 8500, maxPrice: 9500, organic: true,  description: 'Salem turmeric, high curcumin content (5%+). Organic certified.' },
  { crop: 'Turmeric',   variety: 'Erode',         quantity: 40,  unit: 'QUINTAL', grade: 'A', minPrice: 8000, maxPrice: 9000, organic: false, description: 'Erode finger turmeric, bright yellow, aromatic.' },
  { crop: 'Turmeric',   variety: 'Rajapore',      quantity: 60,  unit: 'QUINTAL', grade: 'B', minPrice: 7000, maxPrice: 8000, organic: false, description: 'Rajapore turmeric from Maharashtra, good for powder production.' },

  // Onion
  { crop: 'Onion',      variety: 'Nashik Red',    quantity: 100, unit: 'QUINTAL', grade: 'A', minPrice: 1800, maxPrice: 2400, organic: false, description: 'Nashik red onion, firm, long shelf life. Export quality.' },
  { crop: 'Onion',      variety: 'Bellary',       quantity: 80,  unit: 'QUINTAL', grade: 'B', minPrice: 1400, maxPrice: 1800, organic: false, description: 'Bellary onion from Karnataka, medium size, good taste.' },

  // Tomato
  { crop: 'Tomato',     variety: 'Hybrid',        quantity: 60,  unit: 'QUINTAL', grade: 'A', minPrice: 1200, maxPrice: 2000, organic: false, description: 'Hybrid tomatoes, firm and red, suitable for processing.' },
  { crop: 'Tomato',     variety: 'Desi',          quantity: 40,  unit: 'QUINTAL', grade: 'B', minPrice: 800,  maxPrice: 1400, organic: true,  description: 'Organic desi tomatoes, rich flavor for cooking.' },

  // Chana Dal (Chickpea)
  { crop: 'Chana Dal',  variety: 'Desi',          quantity: 100, unit: 'QUINTAL', grade: 'A', minPrice: 5200, maxPrice: 5800, organic: false, description: 'Desi chana, high protein, split dal ready.' },
  { crop: 'Chana Dal',  variety: 'Kabuli',        quantity: 60,  unit: 'QUINTAL', grade: 'A', minPrice: 6500, maxPrice: 7200, organic: false, description: 'Kabuli chana, large grain, premium quality for retail.' },

  // Mustard
  { crop: 'Mustard',    variety: 'Yellow',        quantity: 80,  unit: 'QUINTAL', grade: 'A', minPrice: 5000, maxPrice: 5600, organic: false, description: 'Yellow mustard seeds, high oil content (38-40%).' },
  { crop: 'Mustard',    variety: 'Black',         quantity: 50,  unit: 'QUINTAL', grade: 'B', minPrice: 4800, maxPrice: 5200, organic: false, description: 'Black mustard for oil pressing, strong flavor.' },

  // Coffee
  { crop: 'Coffee',     variety: 'Arabica',       quantity: 30,  unit: 'QUINTAL', grade: 'A', minPrice: 18000, maxPrice: 22000, organic: true,  description: 'Arabica coffee beans from Coorg, shade-grown organic.' },
  { crop: 'Coffee',     variety: 'Robusta',       quantity: 50,  unit: 'QUINTAL', grade: 'B', minPrice: 12000, maxPrice: 15000, organic: false, description: 'Robusta coffee beans, strong body, good for blends.' },

  // Pepper & Spices
  { crop: 'Pepper',     variety: 'Malabar',      quantity: 20,  unit: 'QUINTAL', grade: 'A', minPrice: 42000, maxPrice: 48000, organic: true,  description: 'Malabar black pepper, bold grade, high piperine content.' },
  { crop: 'Cardamom',    variety: 'Green',        quantity: 10,  unit: 'QUINTAL', grade: 'A', minPrice: 120000, maxPrice: 140000, organic: false, description: 'Green cardamom from Kerala, bold 8mm+, intense aroma.' },

  // Other crops
  { crop: 'Groundnut',  variety: 'Bold',          quantity: 100, unit: 'QUINTAL', grade: 'A', minPrice: 5500, maxPrice: 6200, organic: false, description: 'Bold groundnut from Gujarat, 45% oil content.' },
  { crop: 'Coconut',    variety: 'Hybrid',        quantity: 5000, unit: 'KG',     grade: 'A', minPrice: 25,   maxPrice: 32,   organic: false, description: 'Fresh mature coconuts from Kerala, good copra yield.' },
  { crop: 'Banana',     variety: 'Cavendish',     quantity: 200, unit: 'QUINTAL', grade: 'A', minPrice: 1200, maxPrice: 1600, organic: false, description: 'Cavendish banana from Tamil Nadu, export quality.' },
  { crop: 'Potato',     variety: 'Kufri Jyoti',   quantity: 150, unit: 'QUINTAL', grade: 'B', minPrice: 800,  maxPrice: 1200, organic: false, description: 'Kufri Jyoti potatoes from UP, good for chips and cooking.' },
  { crop: 'Chili',      variety: 'Guntur Sannam', quantity: 30,  unit: 'QUINTAL', grade: 'A', minPrice: 14000, maxPrice: 18000, organic: false, description: 'Guntur Sannam dried red chili, high SHU, deep red color.' },
  { crop: 'Pomegranate', variety: 'Bhagwa',       quantity: 40,  unit: 'QUINTAL', grade: 'A', minPrice: 8000, maxPrice: 10000, organic: true,  description: 'Bhagwa pomegranate from Maharashtra, ruby red arils.' },
  { crop: 'Castor',     variety: 'GCH-7',         quantity: 80,  unit: 'QUINTAL', grade: 'B', minPrice: 5800, maxPrice: 6400, organic: false, description: 'Castor seeds for oil extraction, high oil yield.' },
  { crop: 'Bajra',      variety: 'HHB-67',        quantity: 100, unit: 'QUINTAL', grade: 'B', minPrice: 2100, maxPrice: 2500, organic: false, description: 'Pearl millet from Rajasthan, drought-resistant variety.' },
  { crop: 'Ragi',       variety: 'GPU-28',        quantity: 60,  unit: 'QUINTAL', grade: 'A', minPrice: 3200, maxPrice: 3800, organic: true,  description: 'Organic finger millet from Karnataka, high calcium content.' },
  { crop: 'Chana Dal',  variety: 'JG-11',         quantity: 80,  unit: 'QUINTAL', grade: 'A', minPrice: 4800, maxPrice: 5400, organic: false, description: 'Bengal gram from MP, bold seeds, suitable for besan production.' },
];

// ---------------------------------------------------------------------------
// Global Listings (10)
// ---------------------------------------------------------------------------
const globalListings: (ListingData & { country: string; state: string; currency: 'USD' | 'GBP' })[] = [
  { crop: 'Corn',       variety: 'Yellow Dent',   quantity: 1000, unit: 'TONNE', grade: 'A', minPrice: 185, maxPrice: 215, organic: false, description: 'Yellow dent corn from Iowa, #2 grade, suitable for feed and ethanol.', country: 'USA', state: 'Iowa', currency: 'USD' },
  { crop: 'Soybean',    variety: 'Pioneer',       quantity: 500,  unit: 'TONNE', grade: 'A', minPrice: 410, maxPrice: 450, organic: false, description: 'Pioneer soybean, high protein content, non-GMO.', country: 'USA', state: 'Iowa', currency: 'USD' },
  { crop: 'Almond',     variety: 'Nonpareil',     quantity: 50,   unit: 'TONNE', grade: 'A', minPrice: 6000, maxPrice: 7500, organic: true, description: 'California Nonpareil almonds, USDA Organic certified.', country: 'USA', state: 'California', currency: 'USD' },
  { crop: 'Coffee',     variety: 'Santos',        quantity: 100,  unit: 'TONNE', grade: 'A', minPrice: 5200, maxPrice: 5800, organic: false, description: 'Santos coffee beans from Brazil, medium body, nutty flavor.', country: 'Brazil', state: 'São Paulo', currency: 'USD' },
  { crop: 'Sugarcane',  variety: 'SP80-1816',     quantity: 2000, unit: 'TONNE', grade: 'B', minPrice: 28,  maxPrice: 35,  organic: false, description: 'Brazilian sugarcane for ethanol and sugar production.', country: 'Brazil', state: 'São Paulo', currency: 'USD' },
  { crop: 'Tea',        variety: 'KTDA Purple',   quantity: 20,   unit: 'TONNE', grade: 'A', minPrice: 2800, maxPrice: 3500, organic: true, description: 'Kenyan purple tea, high anthocyanin, EU Organic.', country: 'Kenya', state: 'Central', currency: 'USD' },
  { crop: 'Coffee',     variety: 'AA',            quantity: 30,   unit: 'TONNE', grade: 'A', minPrice: 6200, maxPrice: 7200, organic: false, description: 'Kenya AA coffee beans, bright acidity, berry notes.', country: 'Kenya', state: 'Central', currency: 'USD' },
  { crop: 'Wheat',      variety: 'ASW',           quantity: 800,  unit: 'TONNE', grade: 'A', minPrice: 260, maxPrice: 300, organic: false, description: 'Australian Standard White wheat, high protein.', country: 'Australia', state: 'Western Australia', currency: 'USD' },
  { crop: 'Barley',     variety: 'Bass',          quantity: 400,  unit: 'TONNE', grade: 'B', minPrice: 240, maxPrice: 290, organic: false, description: 'Bass barley for malting and feed.', country: 'Australia', state: 'Western Australia', currency: 'USD' },
  { crop: 'Grapes',     variety: 'Thompson',      quantity: 30,   unit: 'TONNE', grade: 'A', minPrice: 1800, maxPrice: 2200, organic: true, description: 'Thompson Seedless table grapes, USDA Organic.', country: 'USA', state: 'California', currency: 'USD' },
];

// =============================================================================
// MAIN SEED FUNCTION
// =============================================================================
async function main() {
  // Seeding WIPES every table. Two independent guards, both overridable with
  // SEED_FORCE=true when a reset is genuinely intended.
  const forced = process.env.SEED_FORCE === 'true';

  // Guard 1 — the database is not on this machine. This is the one that
  // matters in practice: it catches a local run aimed at hosted Neon.
  if (!forced && !isLocalDatabase(process.env.DATABASE_URL)) {
    let host = 'unknown';
    try { host = new URL(process.env.DATABASE_URL ?? '').hostname; } catch { /* keep 'unknown' */ }
    console.error(`✋ Refusing to seed: DATABASE_URL points at "${host}", which is not a local database.`);
    console.error('   Seeding deletes every row. Point DATABASE_URL at a local postgres');
    console.error('   (docker compose up -d postgres), or set SEED_FORCE=true if you really');
    console.error('   mean to wipe and reset that remote database.');
    process.exit(1);
  }

  // Guard 2 — belt and braces for a production process that somehow reaches a
  // local database (a tunnel, a proxy) and would still be destroying real data.
  if (!forced && process.env.NODE_ENV === 'production') {
    console.error('✋ Refusing to seed: NODE_ENV=production and seeding wipes all data.');
    console.error('   Set SEED_FORCE=true if you really mean to reset the production database.');
    process.exit(1);
  }

  console.log('🌱 Starting CropBid database seed...\n');

  // Clean existing data (order matters due to foreign keys)
  console.log('  Cleaning existing data...');
  await prisma.shipment.deleteMany();
  await prisma.logisticsPartner.deleteMany();
  // Equipment before User — enquiries carry a userId foreign key.
  await prisma.equipmentEnquiry.deleteMany();
  await prisma.equipment.deleteMany();
  await prisma.equipmentDealer.deleteMany();
  // Inputs likewise: AgriInputEnquiry carries a userId foreign key too.
  await prisma.agriInputEnquiry.deleteMany();
  await prisma.agriInput.deleteMany();
  await prisma.inputSupplier.deleteMany();
  await prisma.waitlist.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.negotiation.deleteMany();
  await prisma.transaction.deleteMany();
  await prisma.retailPayment.deleteMany();
  await prisma.retailOrder.deleteMany();
  await prisma.bid.deleteMany();
  await prisma.listing.deleteMany();
  await prisma.agentConfig.deleteMany();
  await prisma.buyerProfile.deleteMany();
  await prisma.farmerProfile.deleteMany();
  await prisma.user.deleteMany();

  const hashedPassword = await hashPassword(DEFAULT_PASSWORD);

  // =========================================================================
  // 1. Create Admin Users
  // =========================================================================
  console.log('  Creating admin users...');
  const admin = await prisma.user.create({
    data: {
      name: 'CropBid Admin',
      email: 'admin@cropbid.test',
      password: hashedPassword,
      role: 'ADMIN',
      phone: normalizePhone('+91-9000000000'),
      location: 'Mumbai',
      country: 'India',
      trustScore: 100,
    },
  });

  // =========================================================================
  // 2. Create Indian Farmers + Profiles
  // =========================================================================
  console.log('  Creating 15 Indian farmers...');
  const farmerUsers: any[] = [];
  const farmerProfiles: any[] = [];

  for (const f of indianFarmers) {
    const user = await prisma.user.create({
      data: {
        name: f.name,
        email: f.email,
        password: hashedPassword,
        role: 'FARMER',
        phone: normalizePhone(f.phone),
        location: f.location,
        country: 'India',
        currency: 'INR',
        trustScore: 40 + Math.random() * 40, // 40-80 range
      },
    });

    const profile = await prisma.farmerProfile.create({
      data: {
        userId: user.id,
        status: 'APPROVED', // seeded demo partners skip the review queue
        farmSizeAcres: f.farmSize,
        cropsGrown: f.crops,
        country: 'India',
        state: f.state,
        fpoName: f.fpo,
        apmcLicense: f.apmc,
        organicCertified: f.organic,
        certificationBody: (f as any).certBody || null,
        verified: Math.random() > 0.3, // 70% verified
      },
    });

    farmerUsers.push(user);
    farmerProfiles.push(profile);
  }

  // =========================================================================
  // 3. Create Global Farmers + Profiles
  // =========================================================================
  console.log('  Creating 5 global farmers...');
  for (const f of globalFarmers) {
    const user = await prisma.user.create({
      data: {
        name: f.name,
        email: f.email,
        password: hashedPassword,
        role: 'FARMER',
        phone: normalizePhone(f.phone),
        location: f.location,
        country: f.country,
        currency: f.currency,
        trustScore: 50 + Math.random() * 30,
      },
    });

    const profile = await prisma.farmerProfile.create({
      data: {
        userId: user.id,
        status: 'APPROVED', // seeded demo partners skip the review queue
        farmSizeAcres: f.farmSize,
        cropsGrown: f.crops,
        country: f.country,
        state: f.state,
        organicCertified: f.organic,
        certificationBody: f.certBody,
        verified: Math.random() > 0.4,
      },
    });

    farmerUsers.push(user);
    farmerProfiles.push(profile);
  }

  // =========================================================================
  // 4. Create Indian Buyers + Profiles
  // =========================================================================
  console.log('  Creating 7 Indian buyers...');
  const buyerUsers: any[] = [];

  for (const b of indianBuyers) {
    const user = await prisma.user.create({
      data: {
        name: b.name,
        email: b.email,
        password: hashedPassword,
        role: 'BUYER',
        phone: normalizePhone(b.phone),
        location: b.location,
        country: 'India',
        currency: 'INR',
        trustScore: 50 + Math.random() * 35,
      },
    });

    await prisma.buyerProfile.create({
      data: {
        userId: user.id,
        status: 'APPROVED', // seeded demo partners skip the review queue
        companyName: b.company,
        companyType: b.type,
        country: 'India',
        taxId: b.taxId,
        annualProcurementVolume: b.volume,
        verified: Math.random() > 0.2,
      },
    });

    buyerUsers.push(user);
  }

  // =========================================================================
  // 5. Create Global Buyers + Profiles
  // =========================================================================
  console.log('  Creating 3 global buyers...');
  for (const b of globalBuyers) {
    const user = await prisma.user.create({
      data: {
        name: b.name,
        email: b.email,
        password: hashedPassword,
        role: 'BUYER',
        phone: normalizePhone(b.phone),
        location: b.location,
        country: b.country,
        currency: b.currency,
        trustScore: 55 + Math.random() * 30,
      },
    });

    await prisma.buyerProfile.create({
      data: {
        userId: user.id,
        status: 'APPROVED', // seeded demo partners skip the review queue
        companyName: b.company,
        companyType: b.type,
        country: b.country,
        taxId: b.taxId,
        annualProcurementVolume: b.volume,
        verified: true,
      },
    });

    buyerUsers.push(user);
  }

  // =========================================================================
  // 6. Create Indian Listings (40)
  // =========================================================================
  console.log('  Creating 40 Indian crop listings...');
  const allListings: any[] = [];

  for (let i = 0; i < indianListings.length; i++) {
    const l = indianListings[i];
    // Distribute listings across Indian farmers (round-robin)
    const farmerProfile = farmerProfiles[i % 15]; // first 15 are Indian
    const farmerUser = farmerUsers[i % 15];
    // On the household shelf only if it is ACTIVE, inside the delivery
    // footprint, and not a bulk lot. TONNE is the tell: nobody sells a
    // household a tonne of anything, and pricing one per kilo produces the
    // sort of number that makes a storefront look broken (a 30-tonne
    // sugarcane lot lands at 48 paise a kilo).
    const onRetailShelf = i < 35
      && RETAIL_CITIES.includes(farmerUser.location)
      && l.unit !== 'TONNE';

    const listing = await prisma.listing.create({
      data: {
        farmerId: farmerProfile.id,
        cropName: l.crop,
        cropVariety: l.variety,
        quantity: l.quantity,
        unit: l.unit,
        qualityGrade: l.grade,
        pricePerUnitMin: l.minPrice,
        pricePerUnitMax: l.maxPrice,
        currency: 'INR',
        harvestDate: new Date(Date.now() - Math.random() * 30 * 24 * 60 * 60 * 1000), // last 30 days
        expiryDate: new Date(Date.now() + (30 + Math.random() * 60) * 24 * 60 * 60 * 1000), // 30-90 days out
        description: l.description,
        images: cropImageFor(l.crop) ? [cropImageFor(l.crop)!] : [],
        organic: l.organic,
        location: farmerUser.location,
        country: 'India',
        state: farmerProfile.state,
        status: i < 35 ? 'ACTIVE' : (i < 38 ? 'IN_AUCTION' : 'SOLD'), // mostly active
        // Stock left for direct sale. A fresh listing has its whole quantity
        // available; a SOLD one has none, matching what acceptBid writes.
        remainingQuantity: i < 38 ? l.quantity : 0,
        // On the consumer shelf only if it is ACTIVE and the farm is in a city
        // we actually deliver to. Without any of this the storefront is dead on
        // arrival, since getRetailCities derives the city picker from live
        // direct-sale stock; without the city test it offers fifteen cities we
        // cannot serve. Retail sits above the wholesale ceiling, as a shop price does.
        directSaleEnabled: onRetailShelf,
        retailPricePerUnit: onRetailShelf ? Math.round(l.maxPrice * 1.15) : null,
      },
    });

    allListings.push(listing);
  }

  // =========================================================================
  // 7. Create Global Listings (10)
  // =========================================================================
  console.log('  Creating 10 global listings...');
  for (let i = 0; i < globalListings.length; i++) {
    const l = globalListings[i];
    // Distribute across global farmers (indices 15-19)
    const farmerIdx = 15 + (i % 5);
    const farmerProfile = farmerProfiles[farmerIdx];

    const listing = await prisma.listing.create({
      data: {
        farmerId: farmerProfile.id,
        cropName: l.crop,
        cropVariety: l.variety,
        quantity: l.quantity,
        unit: l.unit,
        qualityGrade: l.grade,
        pricePerUnitMin: l.minPrice,
        pricePerUnitMax: l.maxPrice,
        currency: l.currency,
        harvestDate: new Date(Date.now() - Math.random() * 30 * 24 * 60 * 60 * 1000),
        expiryDate: new Date(Date.now() + (30 + Math.random() * 60) * 24 * 60 * 60 * 1000),
        description: l.description,
        images: cropImageFor(l.crop) ? [cropImageFor(l.crop)!] : [],
        organic: l.organic,
        location: l.country === 'USA' ? (l.state === 'Iowa' ? 'Des Moines' : 'Sacramento') : l.state,
        country: l.country,
        state: l.state,
        status: 'ACTIVE',
        remainingQuantity: l.quantity,
      },
    });

    allListings.push(listing);
  }

  // =========================================================================
  // 7b. Create Local Shops and their shelves
  // =========================================================================
  // The consumer storefront is shop-first: a shopper picks a city, then a
  // counter, then what is on it. Without LOCAL_SHOP sellers there is nothing
  // to pick, and the whole retail surface reads as a flat list of farm lots.
  //
  // Shops are denominated in KG, unlike the farm lots above, because that is
  // how a neighbourhood shop actually sells and because it keeps the kg path
  // exercised by the seed rather than only by quintal conversion.
  console.log('  Creating local shops and their shelves...');

  const LOCAL_SHOPS = [
    {
      owner: 'Ramji Patil', email: 'ramji@cropbid.test', phone: '+91-9700000001',
      shop: 'Ramji Sabji Bhandar', shopType: 'vegetable', city: 'Pune', state: 'Maharashtra',
      fssai: '11522998000123',
      stock: [
        { crop: 'Tomato',      variety: 'Hybrid',     qty: 120, price: 24, grade: 'A' as const, organic: false },
        { crop: 'Onion',       variety: 'Nashik Red', qty: 300, price: 19, grade: 'A' as const, organic: false },
        { crop: 'Potato',      variety: 'Jyoti',      qty: 200, price: 17, grade: 'B' as const, organic: false },
        { crop: 'Green Chilli',variety: 'Local',      qty: 40,  price: 52, grade: 'A' as const, organic: false },
        { crop: 'Coriander',   variety: 'Local',      qty: 25,  price: 60, grade: 'A' as const, organic: true  },
      ],
    },
    {
      owner: 'Sunita Kale', email: 'sunita.shop@cropbid.test', phone: '+91-9700000002',
      shop: 'Green Basket Fresh', shopType: 'vegetable', city: 'Pune', state: 'Maharashtra',
      fssai: '11522998000124',
      stock: [
        { crop: 'Tomato',   variety: 'Desi',    qty: 80,  price: 28, grade: 'A' as const, organic: true  },
        { crop: 'Spinach',  variety: 'Local',   qty: 30,  price: 35, grade: 'A' as const, organic: true  },
        { crop: 'Cabbage',  variety: 'Local',   qty: 90,  price: 18, grade: 'B' as const, organic: false },
        { crop: 'Carrot',   variety: 'Ooty',    qty: 60,  price: 42, grade: 'A' as const, organic: false },
      ],
    },
    {
      owner: 'Iqbal Shaikh', email: 'iqbal@cropbid.test', phone: '+91-9700000003',
      shop: 'Shaikh Kirana & General Stores', shopType: 'kirana', city: 'Pune', state: 'Maharashtra',
      fssai: '11522998000125',
      stock: [
        { crop: 'Rice',    variety: 'Kolam',      qty: 400, price: 62,  grade: 'A' as const, organic: false },
        { crop: 'Wheat',   variety: 'Sharbati',   qty: 500, price: 38,  grade: 'A' as const, organic: false },
        { crop: 'Chana',   variety: 'Desi',       qty: 150, price: 88,  grade: 'B' as const, organic: false },
        { crop: 'Turmeric',variety: 'Salem',      qty: 40,  price: 145, grade: 'A' as const, organic: true  },
      ],
    },
    {
      owner: 'Pramod Deshmukh', email: 'pramod@cropbid.test', phone: '+91-9700000004',
      shop: 'Deshmukh Bhaji Center', shopType: 'vegetable', city: 'Nagpur', state: 'Maharashtra',
      fssai: '11522998000126',
      stock: [
        { crop: 'Tomato',      variety: 'Local',   qty: 100, price: 22, grade: 'A' as const, organic: false },
        { crop: 'Brinjal',     variety: 'Local',   qty: 70,  price: 26, grade: 'A' as const, organic: false },
        { crop: 'Lady Finger', variety: 'Local',   qty: 45,  price: 38, grade: 'A' as const, organic: false },
        { crop: 'Onion',       variety: 'Local',   qty: 250, price: 20, grade: 'B' as const, organic: false },
      ],
    },
    {
      owner: 'Rekha Wankhede', email: 'rekha@cropbid.test', phone: '+91-9700000005',
      shop: 'Orange City Fresh Mart', shopType: 'general', city: 'Nagpur', state: 'Maharashtra',
      fssai: '11522998000127',
      stock: [
        { crop: 'Orange',   variety: 'Nagpur Santra', qty: 200, price: 55, grade: 'A' as const, organic: false },
        { crop: 'Rice',     variety: 'Chinnor',       qty: 300, price: 58, grade: 'A' as const, organic: false },
        { crop: 'Soybean',  variety: 'Local',         qty: 180, price: 66, grade: 'B' as const, organic: false },
        { crop: 'Coriander',variety: 'Local',         qty: 20,  price: 58, grade: 'A' as const, organic: true  },
      ],
    },
  ];

  let shopListingCount = 0;
  for (const sh of LOCAL_SHOPS) {
    const user = await prisma.user.create({
      data: {
        name: sh.owner,
        email: sh.email,
        password: hashedPassword,
        role: 'FARMER', // the seller role — see the SellerType note on FarmerProfile
        phone: normalizePhone(sh.phone),
        location: sh.city,
        country: 'India',
        currency: 'INR',
        trustScore: 55 + Math.random() * 30,
      },
    });

    const profile = await prisma.farmerProfile.create({
      data: {
        userId: user.id,
        sellerType: 'LOCAL_SHOP',
        status: 'APPROVED', // seeded demo partners skip the review queue
        businessName: sh.shop,
        shopType: sh.shopType,
        address: `${sh.shop}, Main Road, ${sh.city}`,
        fssaiLicense: sh.fssai,
        // Doubles as "categories stocked" for a shop, per the schema note.
        cropsGrown: sh.stock.map((it) => it.crop),
        country: 'India',
        state: sh.state,
        verified: true,
      },
    });

    for (const it of sh.stock) {
      await prisma.listing.create({
        data: {
          farmerId: profile.id,
          cropName: it.crop,
          cropVariety: it.variety,
          quantity: it.qty,
          remainingQuantity: it.qty,
          unit: 'KG',
          qualityGrade: it.grade,
          // A shop's buy/sell spread. The retail price is what a household
          // pays; the range below it is what the shop would take in bulk.
          pricePerUnitMin: Math.round(it.price * 0.8),
          pricePerUnitMax: it.price,
          retailPricePerUnit: it.price,
          directSaleEnabled: true,
          currency: 'INR',
          harvestDate: new Date(Date.now() - Math.random() * 3 * 24 * 60 * 60 * 1000),
          expiryDate: new Date(Date.now() + (5 + Math.random() * 15) * 24 * 60 * 60 * 1000),
          description: `${it.crop} at ${sh.shop}, ${sh.city}. Same-day stock.`,
          images: cropImageFor(it.crop) ? [cropImageFor(it.crop)!] : [],
          organic: it.organic,
          location: sh.city,
          country: 'India',
          state: sh.state,
          status: 'ACTIVE',
        },
      });
      shopListingCount++;
    }
  }

  console.log(`  ✅ Created ${LOCAL_SHOPS.length} local shops holding ${shopListingCount} lines`);


  // =========================================================================
  // 7c. Farms on the household shelf — the Fresh lane
  // =========================================================================
  // The app's storefront has two supply lines: LOCAL SHOPS holding stock a few
  // streets away, and FRESH, bought at the next morning's mandi and delivered
  // that morning. 7b seeded the shops. This seeds the other half.
  //
  // WITHOUT IT THE FRESH LANE IS ONE ITEM. The Indian farmers above are spread
  // across fifteen cities for the wholesale market, and only Pune and Nagpur
  // are retail cities (CLAUDE.md §2), so barely any farm lot lands somewhere a
  // household can be delivered from. That is right for the wholesale seed and
  // wrong for the retail one, so the retail half gets its own farms.
  //
  // Denominated in KG, like the shops, because the app shelves these as
  // household packs and a QUINTAL lot priced per kilo is the same lot with an
  // extra conversion in front of it.
  console.log('  Creating farms on the household shelf...');

  const SHELF_FARMS = [
    {
      owner: 'Anita Jadhav', email: 'anita.farm@cropbid.test', phone: '+91-9700000011',
      city: 'Pune', state: 'Maharashtra', acres: 6,
      stock: [
        { crop: 'Tomato',    variety: 'Pusa Ruby',   qty: 180, price: 23, grade: 'A' as const, organic: true  },
        { crop: 'Spinach',   variety: 'Desi Palak',  qty: 40,  price: 32, grade: 'A' as const, organic: true  },
        { crop: 'Cauliflower', variety: 'Snowball',  qty: 90,  price: 25, grade: 'A' as const, organic: false },
        { crop: 'Coriander', variety: 'Local',       qty: 22,  price: 54, grade: 'A' as const, organic: true  },
      ],
    },
    {
      owner: 'Vitthal Shinde', email: 'vitthal.farm@cropbid.test', phone: '+91-9700000012',
      city: 'Pune', state: 'Maharashtra', acres: 11,
      stock: [
        { crop: 'Onion',     variety: 'Nashik Red',  qty: 400, price: 17, grade: 'A' as const, organic: false },
        { crop: 'Potato',    variety: 'Jyoti',       qty: 350, price: 15, grade: 'B' as const, organic: false },
        { crop: 'Grapes',    variety: 'Thompson',    qty: 120, price: 68, grade: 'A' as const, organic: false },
        { crop: 'Wheat',     variety: 'Sharbati',    qty: 500, price: 35, grade: 'A' as const, organic: false },
      ],
    },
    {
      owner: 'Shalini Rane', email: 'shalini.farm@cropbid.test', phone: '+91-9700000013',
      city: 'Nagpur', state: 'Maharashtra', acres: 8,
      stock: [
        { crop: 'Orange',     variety: 'Nagpur Santra', qty: 260, price: 52, grade: 'A' as const, organic: false },
        { crop: 'Brinjal',    variety: 'Local',         qty: 80,  price: 24, grade: 'A' as const, organic: true  },
        { crop: 'Lady Finger',variety: 'Local',         qty: 55,  price: 36, grade: 'A' as const, organic: false },
        { crop: 'Turmeric',   variety: 'Salem',         qty: 45,  price: 138, grade: 'A' as const, organic: true },
      ],
    },
    {
      owner: 'Kishor Meshram', email: 'kishor.farm@cropbid.test', phone: '+91-9700000014',
      city: 'Nagpur', state: 'Maharashtra', acres: 14,
      stock: [
        { crop: 'Green Chilli', variety: 'Guntur',   qty: 35,  price: 48, grade: 'A' as const, organic: false },
        { crop: 'Cabbage',      variety: 'Local',    qty: 110, price: 15, grade: 'B' as const, organic: false },
        { crop: 'Carrot',       variety: 'Ooty',     qty: 70,  price: 39, grade: 'A' as const, organic: false },
        { crop: 'Rice',         variety: 'Chinnor',  qty: 420, price: 55, grade: 'A' as const, organic: false },
      ],
    },
  ];

  let shelfFarmLots = 0;
  for (const f of SHELF_FARMS) {
    const user = await prisma.user.create({
      data: {
        name: f.owner,
        email: f.email,
        password: hashedPassword,
        role: 'FARMER',
        phone: normalizePhone(f.phone),
        location: f.city,
        country: 'India',
        currency: 'INR',
        trustScore: 60 + Math.random() * 30,
      },
    });

    const profile = await prisma.farmerProfile.create({
      data: {
        userId: user.id,
        // FARMER, not LOCAL_SHOP: that is exactly what puts these in the Fresh
        // lane rather than the shop list. The app derives the lane from
        // sellerType and never stores it.
        sellerType: 'FARMER',
        status: 'APPROVED', // seeded demo partners skip the review queue
        farmSizeAcres: f.acres,
        cropsGrown: f.stock.map((it) => it.crop),
        country: 'India',
        state: f.state,
        verified: true,
      },
    });

    for (const it of f.stock) {
      await prisma.listing.create({
        data: {
          farmerId: profile.id,
          cropName: it.crop,
          cropVariety: it.variety,
          quantity: it.qty,
          remainingQuantity: it.qty,
          unit: 'KG',
          pricePerUnitMin: Math.round(it.price * 0.85),
          pricePerUnitMax: it.price,
          currency: 'INR',
          qualityGrade: it.grade,
          organic: it.organic,
          harvestDate: new Date(Date.now() - Math.random() * 5 * 24 * 60 * 60 * 1000),
          expiryDate: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
          description: `${it.variety} ${it.crop.toLowerCase()} from ${f.owner}'s farm near ${f.city}.`,
          images: cropImageFor(it.crop) ? [cropImageFor(it.crop)!] : [],
          location: f.city,
          country: 'India',
          state: f.state,
          status: 'ACTIVE',
          // The whole point of this block: on the household shelf, priced for
          // a household. The farmer's own retail price, so no shelf margin is
          // applied on top of it.
          directSaleEnabled: true,
          retailPricePerUnit: it.price,
        },
      });
      shelfFarmLots++;
    }
  }

  console.log(`  ✅ Created ${SHELF_FARMS.length} shelf farms holding ${shelfFarmLots} lots`);

  // =========================================================================
  // 7d. CropBid's own Fresh list
  // =========================================================================
  // Prices are made up, for a development database only. On production an
  // admin types them at Admin → Fresh, and an item nobody priced is not shown.
  console.log("  Pricing CropBid's own Fresh list...");
  const FRESH_PRICES: Record<string, number> = {
    tomato: 28, onion: 32, potato: 24, 'green-chilli': 80, coriander: 120, ginger: 110, garlic: 160, lemon: 90,
    spinach: 60, methi: 70, brinjal: 45, 'lady-finger': 60, cauliflower: 40, cabbage: 28, carrot: 48,
    capsicum: 80, cucumber: 36, 'bottle-gourd': 34, 'green-peas': 90, mushroom: 220,
    banana: 45, orange: 60, apple: 160, pomegranate: 170, papaya: 40, guava: 70,
    'cow-milk': 60, 'buffalo-milk': 74, curd: 90, paneer: 380, ghee: 640,
  };
  for (const city of FRESH_CITIES) {
    await saveFreshItems(Object.entries(FRESH_PRICES).map(([key, pricePerKg]) => ({
      key, pricePerKg, on: true, dailyKg: 50,
    })), city);
  }
  console.log(`  ✅ Priced ${Object.keys(FRESH_PRICES).length} Fresh items in ${FRESH_CITIES.join(' and ')}`);

  // =========================================================================
  // 8. Create Agent Configs (30)
  // =========================================================================
  console.log('  Creating 30 agent configs...');
  const styles: ('AGGRESSIVE' | 'BALANCED' | 'CONSERVATIVE')[] = ['AGGRESSIVE', 'BALANCED', 'CONSERVATIVE'];
  const allAgentConfigs: any[] = [];

  // Farmer agents
  for (let i = 0; i < farmerUsers.length; i++) {
    const config = await prisma.agentConfig.create({
      data: {
        userId: farmerUsers[i].id,
        agentType: 'FARMER_AGENT',
        autoNegotiate: Math.random() > 0.3,
        active: Math.random() > 0.2,
        minPrice: indianListings[i % indianListings.length]?.minPrice || 2000,
        preferredCrops: [],
        negotiationStyle: styles[i % 3],
        autoAcceptThreshold: (indianListings[i % indianListings.length]?.maxPrice || 3000) * 0.95,
      },
    });
    allAgentConfigs.push(config);
  }

  // Buyer agents
  for (let i = 0; i < buyerUsers.length; i++) {
    const config = await prisma.agentConfig.create({
      data: {
        userId: buyerUsers[i].id,
        agentType: 'BUYER_AGENT',
        autoNegotiate: Math.random() > 0.4,
        active: Math.random() > 0.3,
        maxPrice: 5000 + Math.random() * 5000,
        preferredCrops: ['rice', 'wheat', 'soybean', 'cotton'].slice(0, 2 + Math.floor(Math.random() * 3)),
        negotiationStyle: styles[i % 3],
        qualityRequirements: { minGrade: i % 2 === 0 ? 'A' : 'B', maxMoisture: 12 + Math.floor(Math.random() * 4) },
        maxDistanceKm: 200 + Math.floor(Math.random() * 800),
      },
    });
    allAgentConfigs.push(config);
  }

  // =========================================================================
  // 9. Create Bids (20)
  // =========================================================================
  console.log('  Creating 20 sample bids...');
  const bidStatuses: ('PENDING' | 'ACCEPTED' | 'REJECTED' | 'COUNTERED')[] = ['PENDING', 'ACCEPTED', 'REJECTED', 'COUNTERED'];
  const allBids: any[] = [];

  for (let i = 0; i < 20; i++) {
    const listing = allListings[i % allListings.length];
    const buyer = buyerUsers[i % buyerUsers.length];

    // Bid somewhere between min and max price
    const bidPrice = listing.pricePerUnitMin + Math.random() * (listing.pricePerUnitMax - listing.pricePerUnitMin);
    const roundedBidPrice = Math.round(bidPrice / 10) * 10; // Round to nearest 10

    const bid = await prisma.bid.create({
      data: {
        listingId: listing.id,
        buyerId: buyer.id,
        bidPricePerUnit: roundedBidPrice,
        totalAmount: roundedBidPrice * listing.quantity,
        quantity: listing.quantity,
        currency: listing.currency,
        message: i % 3 === 0 ? 'Interested in bulk purchase. Can arrange own transport.' : null,
        isAgentBid: i % 2 === 0,
        status: bidStatuses[i % 4],
        counterPrice: bidStatuses[i % 4] === 'COUNTERED' ? roundedBidPrice * 1.05 : null,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    allBids.push(bid);
  }

  // =========================================================================
  // 10. Create Negotiations (5)
  // =========================================================================
  console.log('  Creating 5 sample negotiations...');

  for (let i = 0; i < 5; i++) {
    const listing = allListings[i];
    const bid = allBids[i];
    const farmerAgent = allAgentConfigs[i % farmerUsers.length];
    const buyerAgent = allAgentConfigs[farmerUsers.length + (i % buyerUsers.length)];

    const basePrice = listing.pricePerUnitMin;
    const outcomes: ('DEAL' | 'NO_DEAL' | 'IN_PROGRESS')[] = ['DEAL', 'DEAL', 'NO_DEAL', 'IN_PROGRESS', 'IN_PROGRESS'];

    // Build realistic negotiation rounds
    const rounds = [];
    let currentPrice = basePrice * 0.85;

    for (let r = 0; r < (outcomes[i] === 'IN_PROGRESS' ? 2 : 3); r++) {
      // Buyer offers
      rounds.push({
        round: r + 1,
        from: 'buyer_agent',
        action: r === 2 && outcomes[i] === 'DEAL' ? 'accept' : 'counter',
        price: Math.round(currentPrice),
        reasoning: r === 0
          ? `Starting with a competitive offer based on current market rates for ${listing.cropName}.`
          : `Increasing offer by 5% to move closer to agreement.`,
      });

      currentPrice *= 1.05;

      if (r === 2 && outcomes[i] === 'DEAL') break;

      // Farmer responds
      rounds.push({
        round: r + 1,
        from: 'farmer_agent',
        action: r === 2 && outcomes[i] === 'NO_DEAL' ? 'reject' : 'counter',
        price: Math.round(listing.pricePerUnitMax * (1 - r * 0.05)),
        reasoning: r === 0
          ? `The offer is below our minimum. Countering with a price reflecting the quality grade ${listing.qualityGrade}.`
          : `Reducing ask by 5% as a goodwill gesture, but cannot go lower.`,
      });
    }

    await prisma.negotiation.create({
      data: {
        listingId: listing.id,
        bidId: bid.id,
        farmerAgentId: farmerAgent.id,
        buyerAgentId: buyerAgent.id,
        rounds: rounds,
        finalOutcome: outcomes[i],
        startedAt: new Date(Date.now() - Math.random() * 7 * 24 * 60 * 60 * 1000),
        endedAt: outcomes[i] !== 'IN_PROGRESS' ? new Date() : null,
      },
    });
  }

  // =========================================================================
  // 11. Create Transactions (10)
  // =========================================================================
  console.log('  Creating 10 sample transactions...');
  const paymentStatuses: ('ESCROW' | 'RELEASED' | 'REFUNDED')[] = ['ESCROW', 'RELEASED', 'RELEASED', 'RELEASED', 'ESCROW'];
  const deliveryStatuses: ('PENDING' | 'IN_TRANSIT' | 'DELIVERED' | 'CONFIRMED')[] = ['PENDING', 'IN_TRANSIT', 'DELIVERED', 'CONFIRMED', 'PENDING'];

  for (let i = 0; i < 10; i++) {
    const listing = allListings[5 + i]; // Use different listings than negotiations
    const bid = allBids[5 + i];
    const farmer = farmerUsers[(5 + i) % farmerUsers.length];
    const buyer = buyerUsers[i % buyerUsers.length];

    const finalPrice = listing.pricePerUnitMin + (listing.pricePerUnitMax - listing.pricePerUnitMin) * 0.7;
    const totalAmount = finalPrice * listing.quantity;
    const platformFee = totalAmount * 0.02;

    await prisma.transaction.create({
      data: {
        listingId: listing.id,
        bidId: bid.id,
        farmerId: farmer.id,
        buyerId: buyer.id,
        finalPricePerUnit: Math.round(finalPrice),
        totalAmount: Math.round(totalAmount),
        currency: listing.currency,
        platformFeePercent: 2.0,
        platformFeeAmount: Math.round(platformFee),
        paymentStatus: paymentStatuses[i % 5],
        deliveryStatus: deliveryStatuses[i % 5],
      },
    });
  }

  // =========================================================================
  // 12. Create Notifications (sample)
  // =========================================================================
  console.log('  Creating sample notifications...');
  const notificationTypes = [
    { type: 'NEW_BID', title: 'New bid received!', message: 'You received a new bid of ₹3,200/quintal on your Rice listing.' },
    { type: 'BID_ACCEPTED', title: 'Your bid was accepted!', message: 'Congratulations! The farmer accepted your bid for Wheat.' },
    { type: 'AGENT_ACTION', title: 'Your AI agent made a decision', message: 'Your agent counter-offered ₹2,800/quintal for Soybean.' },
    { type: 'TRANSACTION_UPDATE', title: 'Payment released', message: 'Payment of ₹48,000 has been released to your account.' },
    { type: 'PROFILE_VERIFIED', title: 'Profile verified!', message: 'Your farmer profile has been verified by CropBid admin.' },
  ];

  for (let i = 0; i < 20; i++) {
    const user = [...farmerUsers, ...buyerUsers][i % (farmerUsers.length + buyerUsers.length)];
    const notif = notificationTypes[i % notificationTypes.length];

    await prisma.notification.create({
      data: {
        userId: user.id,
        type: notif.type,
        title: notif.title,
        message: notif.message,
        read: Math.random() > 0.5,
      },
    });
  }

  // =========================================================================
  // 12. Logistics Partners (8)
  // =========================================================================
  const logisticsPartners = await Promise.all([
    prisma.logisticsPartner.create({
      data: {
        name: 'SpeedHaul Logistics',
        type: 'TRUCKING',
        coverageRegions: ['Maharashtra', 'Gujarat', 'Karnataka', 'Rajasthan', 'Madhya Pradesh'],
        coverageCountries: ['India'],
        vehicleTypes: ['10-ton truck', '20-ton truck'],
        minQuantityKg: 500, maxQuantityKg: 50000,
        costPerKmPerKg: 0.003, avgDeliveryDays: 3, rating: 4.2,
        contactEmail: 'ops@speedhaul.in', contactPhone: '+91-9000000001',
        commissionPercent: 7.5,
      },
    }),
    prisma.logisticsPartner.create({
      data: {
        name: 'ColdChain Express',
        type: 'COLD_CHAIN',
        coverageRegions: ['Maharashtra', 'Delhi', 'Tamil Nadu', 'Karnataka', 'Kerala'],
        coverageCountries: ['India'],
        vehicleTypes: ['Reefer Van', 'Cold Truck'],
        minQuantityKg: 200, maxQuantityKg: 20000,
        costPerKmPerKg: 0.008, avgDeliveryDays: 2, rating: 4.5,
        contactEmail: 'dispatch@coldchain.in', contactPhone: '+91-9000000002',
        commissionPercent: 8.0,
      },
    }),
    prisma.logisticsPartner.create({
      data: {
        name: 'Kisan Transport Co',
        type: 'LOCAL',
        coverageRegions: ['Punjab', 'Haryana', 'Uttar Pradesh', 'Delhi'],
        coverageCountries: ['India'],
        vehicleTypes: ['Tractor Trolley', 'Mini Truck'],
        minQuantityKg: 100, maxQuantityKg: 10000,
        costPerKmPerKg: 0.002, avgDeliveryDays: 1, rating: 3.8,
        contactEmail: 'book@kisantransport.in', contactPhone: '+91-9000000003',
        commissionPercent: 6.0,
      },
    }),
    prisma.logisticsPartner.create({
      data: {
        name: 'BharatFreight',
        type: 'FREIGHT',
        coverageRegions: ['Maharashtra', 'Gujarat', 'Karnataka', 'Tamil Nadu', 'Delhi', 'Punjab', 'Uttar Pradesh', 'Andhra Pradesh', 'Telangana', 'West Bengal'],
        coverageCountries: ['India'],
        vehicleTypes: ['Container', 'Flatbed', '40ft Trailer'],
        minQuantityKg: 5000, maxQuantityKg: 100000,
        costPerKmPerKg: 0.0015, avgDeliveryDays: 5, rating: 4.0,
        contactEmail: 'logistics@bharatfreight.in', contactPhone: '+91-9000000004',
        commissionPercent: 5.0,
      },
    }),
    prisma.logisticsPartner.create({
      data: {
        name: 'Global Agri Shipping',
        type: 'EXPORT',
        coverageRegions: [],
        coverageCountries: ['India', 'USA', 'Kenya', 'Brazil', 'Australia', 'UK', 'UAE'],
        vehicleTypes: ['Container Ship', 'Air Cargo'],
        minQuantityKg: 10000, maxQuantityKg: 500000,
        costPerKmPerKg: 0.01, avgDeliveryDays: 21, rating: 4.3,
        contactEmail: 'trade@globalagrishipping.com', contactPhone: '+91-9000000005',
        commissionPercent: 10.0,
      },
    }),
    prisma.logisticsPartner.create({
      data: {
        name: 'MidWest Haulers',
        type: 'TRUCKING',
        coverageRegions: ['Iowa', 'Illinois', 'Indiana', 'Ohio'],
        coverageCountries: ['USA'],
        vehicleTypes: ['Semi Truck', 'Grain Hopper'],
        minQuantityKg: 5000, maxQuantityKg: 100000,
        costPerKmPerKg: 0.001, avgDeliveryDays: 2, rating: 4.1,
        contactEmail: 'dispatch@midwesthaulers.com', contactPhone: '+1-5551234567',
        commissionPercent: 7.0,
      },
    }),
    prisma.logisticsPartner.create({
      data: {
        name: 'FreshMove India',
        type: 'COLD_CHAIN',
        coverageRegions: ['Tamil Nadu', 'Kerala', 'Karnataka', 'Andhra Pradesh', 'Telangana'],
        coverageCountries: ['India'],
        vehicleTypes: ['Reefer 14ft', 'Reefer 24ft'],
        minQuantityKg: 100, maxQuantityKg: 15000,
        costPerKmPerKg: 0.007, avgDeliveryDays: 2, rating: 4.4,
        contactEmail: 'ops@freshmove.in', contactPhone: '+91-9000000007',
        commissionPercent: 8.5,
      },
    }),
    prisma.logisticsPartner.create({
      data: {
        name: 'RuralConnect',
        type: 'LOCAL',
        coverageRegions: ['Rajasthan', 'Madhya Pradesh', 'Gujarat'],
        coverageCountries: ['India'],
        vehicleTypes: ['Pickup Van', 'Mini Truck'],
        minQuantityKg: 50, maxQuantityKg: 5000,
        costPerKmPerKg: 0.0025, avgDeliveryDays: 1, rating: 3.9,
        contactEmail: 'connect@ruralconnect.in', contactPhone: '+91-9000000008',
        commissionPercent: 6.5,
      },
    }),
  ]);

  console.log(`  ✅ Created ${logisticsPartners.length} logistics partners`);

  // =========================================================================
  // 12b. Equipment Dealers + Machinery Catalogue
  // =========================================================================
  // Lead-gen catalogue: dealers are curated partners (no login), farmers raise
  // enquiries. The rows themselves live in ./equipmentCatalogue so that
  // seedEquipment.ts — the additive loader that can safely run against
  // production — stays in step with this one.
  console.log('  Creating equipment dealers and machinery...');

  const dealerIdByName = new Map<string, string>();
  for (const d of EQUIPMENT_DEALERS) {
    const row = await prisma.equipmentDealer.create({
      data: {
        name: d.name,
        location: d.location,
        state: d.state,
        contactPhone: d.contactPhone,
        contactEmail: d.contactEmail ?? null,
        verified: d.verified ?? false,
        rating: d.rating ?? 4.0,
        smamEmpanelled: d.smamEmpanelled ?? false,
      },
      select: { id: true },
    });
    dealerIdByName.set(d.name, row.id);
  }

  for (const e of EQUIPMENT_CATALOGUE) {
    await prisma.equipment.create({
      data: {
        dealerId: dealerIdByName.get(e.dealer)!,
        title: e.title,
        category: e.category,
        brand: e.brand ?? null,
        modelName: e.modelName ?? null,
        condition: e.condition,
        yearMade: e.yearMade ?? null,
        mode: e.mode,
        salePrice: e.salePrice ?? null,
        rentPricePerDay: e.rentPricePerDay ?? null,
        rentPricePerHour: e.rentPricePerHour ?? null,
        securityDeposit: e.securityDeposit ?? null,
        powerHp: e.powerHp ?? null,
        specs: e.specs,
        description: e.description ?? null,
        location: e.location,
        state: e.state,
      },
    });
  }

  console.log(`  ✅ Created ${EQUIPMENT_DEALERS.length} equipment dealers and ${EQUIPMENT_CATALOGUE.length} machines`);

  // =========================================================================
  // 12c. Input Suppliers + Seed & Fertiliser Catalogue
  // =========================================================================
  // Same shape as 12b. The difference is the licences: this is a development
  // database, so the catalogue's placeholder licence numbers are written here
  // and the licence gate has something to pass. seedAgriInputs.ts, which runs
  // against production, deliberately writes none (see supplierLoadFields).
  console.log('  Creating input suppliers and the seed & fertiliser catalogue...');

  const supplierIdByName = new Map<string, string>();
  for (const s of INPUT_SUPPLIERS) {
    const row = await prisma.inputSupplier.create({
      data: {
        name: s.name,
        location: s.location,
        state: s.state,
        contactPhone: s.contactPhone,
        contactEmail: s.contactEmail ?? null,
        verified: s.verified ?? false,
        rating: s.rating ?? 4.0,
        seedLicence: s.seedLicence ?? null,
        fertiliserLicence: s.fertiliserLicence ?? null,
        pesticideLicence: s.pesticideLicence ?? null,
      },
      select: { id: true },
    });
    supplierIdByName.set(s.name, row.id);
  }

  for (const p of AGRI_INPUT_CATALOGUE) {
    await prisma.agriInput.create({
      data: {
        supplierId: supplierIdByName.get(p.supplier)!,
        title: p.title,
        category: p.category,
        brand: p.brand ?? null,
        cropNames: p.cropNames,
        packSize: p.packSize,
        pricePerPack: p.pricePerPack,
        subsidised: p.subsidised ?? false,
        composition: p.composition ?? null,
        germinationPct: p.germinationPct ?? null,
        seedTreatment: p.seedTreatment ?? null,
        dosagePerAcre: p.dosagePerAcre ?? null,
        specs: p.specs ?? [],
        description: p.description ?? null,
        location: p.location,
        state: p.state,
      },
    });
  }

  console.log(`  ✅ Created ${INPUT_SUPPLIERS.length} input suppliers and ${AGRI_INPUT_CATALOGUE.length} products`);

  // =========================================================================
  // 13. Create Consumer Test Account (direct-to-consumer retail buyer)
  // =========================================================================
  // No profile needed — CONSUMER skips onboarding entirely (mobile RootNavigator).
  console.log('  Creating consumer test account...');
  await prisma.user.create({
    data: {
      name: 'Priya Sharma',
      email: 'priya@cropbid.test',
      password: hashedPassword,
      role: 'CONSUMER',
      phone: normalizePhone('+91-9123456789'),
      location: 'Pune',
      country: 'India',
      currency: 'INR',
      trustScore: 50,
    },
  });

  // =========================================================================
  // Summary
  // =========================================================================
  const counts = {
    users: await prisma.user.count(),
    farmerProfiles: await prisma.farmerProfile.count(),
    buyerProfiles: await prisma.buyerProfile.count(),
    listings: await prisma.listing.count(),
    agentConfigs: await prisma.agentConfig.count(),
    bids: await prisma.bid.count(),
    negotiations: await prisma.negotiation.count(),
    transactions: await prisma.transaction.count(),
    notifications: await prisma.notification.count(),
    logisticsPartners: await prisma.logisticsPartner.count(),
    equipmentDealers: await prisma.equipmentDealer.count(),
    equipment: await prisma.equipment.count(),
    inputSuppliers: await prisma.inputSupplier.count(),
    agriInputs: await prisma.agriInput.count(),
  };

  console.log('\n🌾 Seed completed! Database populated with:\n');
  console.log(`  👤 Users:              ${counts.users} (1 admin, 20 farmers, 10 buyers, 1 consumer)`);
  console.log(`  🧑‍🌾 Farmer Profiles:     ${counts.farmerProfiles}`);
  console.log(`  🏢 Buyer Profiles:      ${counts.buyerProfiles}`);
  console.log(`  📦 Listings:            ${counts.listings} (40 Indian + 10 global)`);
  console.log(`  🤖 Agent Configs:       ${counts.agentConfigs}`);
  console.log(`  💰 Bids:                ${counts.bids}`);
  console.log(`  🤝 Negotiations:        ${counts.negotiations}`);
  console.log(`  📋 Transactions:        ${counts.transactions}`);
  console.log(`  🔔 Notifications:       ${counts.notifications}`);
  console.log(`  🚚 Logistics Partners:  ${counts.logisticsPartners}`);
  console.log(`  🏪 Equipment Dealers:   ${counts.equipmentDealers}`);
  console.log(`  🚜 Equipment:           ${counts.equipment}`);
  console.log(`  🌱 Input Suppliers:     ${counts.inputSuppliers}`);
  console.log(`  🧪 Agri Inputs:         ${counts.agriInputs}`);
  console.log('\n  All test users password: password123');
  console.log('  Admin login: admin@cropbid.test / password123');
  console.log('  Sample farmer: rajesh@cropbid.test / password123');
  console.log('  Sample buyer: vikram@cropbid.test / password123');
  console.log('  Sample consumer: priya@cropbid.test / password123\n');
}

// =============================================================================
// RUN
// =============================================================================
main()
  .catch((e) => {
    console.error('❌ Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
