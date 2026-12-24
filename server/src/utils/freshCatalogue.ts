// =============================================================================
// The Fresh list: what CropBid itself buys at the mandi and sells to homes
// =============================================================================
// The one list. An admin gives an item a price (services/fresh.service.ts) and
// it goes on sale; an item with no price is on this list and nowhere else, so
// nothing here is a promise to a shopper until somebody has priced it.
//
//   key      stored on the listing (Listing.freshKey). Never change one: the
//            listing, its photo and its price hang off it. Names can change.
//   feed     the crop's name in the government mandi feed (mandiCommodities),
//            so the admin sees that day's rate beside the price they type.
//            null where the feed has no such thing.
//   packsKg  the sizes a shopper can tap. The first is also the step of the
//            plus and minus buttons. Milk is counted at 1 litre = 1 kilo,
//            which is how every listing already holds it, and `liquid` says
//            to show it in litres.
//
// Hindi and Marathi names are what a Nagpur household calls the thing, shown
// with the English name beside them. The emoji are ones Android 11 can draw,
// because newer ones show as an empty box on the phones people have.
// =============================================================================

export type FreshCategory = 'veg' | 'fruits' | 'dairy';

export interface FreshItem {
  key: string;
  name: string;
  hi: string;
  mr: string;
  category: FreshCategory;
  emoji: string;
  feed: string | null;
  packsKg: number[];
  liquid: boolean;
}

type Row = [key: string, name: string, hi: string, mr: string, emoji: string, feed: string | null, packsKg: number[]];

const LEAF = [0.25, 0.5];
const HERB = [0.1, 0.25];
const SMALL = [0.25, 0.5, 1];
const MEDIUM = [0.5, 1, 2];
const LARGE = [1, 2, 5];

const VEG: Row[] = [
  ['tomato', 'Tomato', 'टमाटर', 'टोमॅटो', '🍅', 'Tomato', MEDIUM],
  ['onion', 'Onion', 'प्याज़', 'कांदा', '🧅', 'Onion', LARGE],
  ['potato', 'Potato', 'आलू', 'बटाटा', '🥔', 'Potato', LARGE],
  ['green-chilli', 'Green Chilli', 'हरी मिर्च', 'हिरवी मिरची', '🌶️', 'Green Chilli', [0.1, 0.25, 0.5]],
  ['coriander', 'Coriander Leaves', 'हरा धनिया', 'कोथिंबीर', '🌿', 'Coriander(Leaves)', HERB],
  ['ginger', 'Ginger', 'अदरक', 'आले', '🌱', 'Ginger(Green)', [0.1, 0.25, 0.5]],
  ['garlic', 'Garlic', 'लहसुन', 'लसूण', '🧄', 'Garlic', [0.1, 0.25, 0.5]],
  ['lemon', 'Lemon (Nimbu)', 'नींबू', 'लिंबू', '🍋', 'Lime', SMALL],
  ['curry-leaves', 'Curry Leaves', 'कढ़ी पत्ता', 'कढीपत्ता', '🌿', null, HERB],
  ['spinach', 'Spinach', 'पालक', 'पालक', '🥬', 'Spinach', LEAF],
  ['methi', 'Methi (Fenugreek)', 'मेथी', 'मेथी', '🥬', 'Methi(Leaves)', LEAF],
  ['mint', 'Mint (Pudina)', 'पुदीना', 'पुदिना', '🌿', 'Mint(Pudina)', HERB],
  ['spring-onion', 'Spring Onion', 'हरा प्याज़', 'कांद्याची पात', '🥬', 'Onion Green', LEAF],
  ['brinjal', 'Brinjal', 'बैंगन', 'वांगी', '🍆', 'Brinjal', MEDIUM],
  ['lady-finger', 'Lady Finger (Bhindi)', 'भिंडी', 'भेंडी', '🥒', 'Bhindi(Ladies Finger)', SMALL],
  ['cauliflower', 'Cauliflower', 'फूलगोभी', 'फुलकोबी', '🥦', 'Cauliflower', MEDIUM],
  ['cabbage', 'Cabbage', 'पत्तागोभी', 'कोबी', '🥬', 'Cabbage', MEDIUM],
  ['carrot', 'Carrot', 'गाजर', 'गाजर', '🥕', 'Carrot', MEDIUM],
  ['beetroot', 'Beetroot', 'चुकंदर', 'बीट', '🍠', 'Beetroot', SMALL],
  ['radish', 'Radish', 'मूली', 'मुळा', '🥬', 'Raddish', MEDIUM],
  ['capsicum', 'Capsicum', 'शिमला मिर्च', 'ढोबळी मिरची', '🫑', 'Capsicum', SMALL],
  ['cucumber', 'Cucumber', 'खीरा', 'काकडी', '🥒', 'Cucumbar(Kheera)', MEDIUM],
  ['bottle-gourd', 'Bottle Gourd (Lauki)', 'लौकी', 'दुधी भोपळा', '🥒', 'Bottle gourd', MEDIUM],
  ['bitter-gourd', 'Bitter Gourd (Karela)', 'करेला', 'कारले', '🥒', 'Bitter gourd', SMALL],
  ['ridge-gourd', 'Ridge Gourd (Turai)', 'तोरई', 'दोडका', '🥒', 'Ridgeguard(Tori)', SMALL],
  ['sponge-gourd', 'Sponge Gourd (Gilki)', 'गिलकी', 'घोसाळे', '🥒', 'Sponge gourd', SMALL],
  ['ivy-gourd', 'Ivy Gourd (Kundru)', 'कुंदरू', 'तोंडली', '🥒', 'Little gourd(Kundru)', SMALL],
  ['pumpkin', 'Pumpkin', 'कद्दू', 'लाल भोपळा', '🎃', 'Pumpkin', MEDIUM],
  ['drumstick', 'Drumstick', 'सहजन', 'शेवगा', '🌱', 'Drumstick', SMALL],
  ['cluster-beans', 'Cluster Beans (Gawar)', 'ग्वार फली', 'गवार', '🌱', 'Cluster beans', SMALL],
  ['french-beans', 'French Beans', 'फ्रेंच बीन्स', 'फरसबी', '🌱', 'French Beans(Frasbean)', SMALL],
  ['green-peas', 'Green Peas', 'हरी मटर', 'मटार', '🌱', 'Green Peas', MEDIUM],
  ['sweet-corn', 'Sweet Corn (Bhutta)', 'भुट्टा', 'मक्याचे कणीस', '🌽', 'Sweet Corn', MEDIUM],
  ['mushroom', 'Button Mushroom', 'मशरूम', 'मशरूम', '🍄', 'Mashrooms', [0.2, 0.5, 1]],
  ['sweet-potato', 'Sweet Potato', 'शकरकंद', 'रताळे', '🍠', 'Sweet Potato', MEDIUM],
];

const FRUITS: Row[] = [
  ['banana', 'Banana', 'केला', 'केळी', '🍌', 'Banana', MEDIUM],
  ['orange', 'Orange (Santra)', 'संतरा', 'संत्री', '🍊', 'Orange', LARGE],
  ['apple', 'Apple', 'सेब', 'सफरचंद', '🍎', 'Apple', MEDIUM],
  ['pomegranate', 'Pomegranate', 'अनार', 'डाळिंब', '🍎', 'Pomegranate', MEDIUM],
  ['papaya', 'Papaya', 'पपीता', 'पपई', '🥭', 'Papaya', [1, 2]],
  ['guava', 'Guava', 'अमरूद', 'पेरू', '🍐', 'Guava', MEDIUM],
  ['grapes', 'Grapes', 'अंगूर', 'द्राक्षे', '🍇', 'Grapes', MEDIUM],
  ['mosambi', 'Mosambi (Sweet Lime)', 'मौसंबी', 'मोसंबी', '🍋', 'Mousambi(Sweet Lime)', LARGE],
  ['chikoo', 'Chikoo (Sapota)', 'चीकू', 'चिकू', '🥔', 'Chikoos(Sapota)', MEDIUM],
  ['mango', 'Mango', 'आम', 'आंबा', '🥭', 'Mango', LARGE],
  ['watermelon', 'Watermelon', 'तरबूज', 'कलिंगड', '🍉', 'Water Melon', [2, 3, 5]],
  ['muskmelon', 'Muskmelon', 'खरबूजा', 'खरबूज', '🍈', 'Karbuja(Musk Melon)', [1, 2]],
  ['pineapple', 'Pineapple', 'अनानास', 'अननस', '🍍', 'Pineapple', [1, 2]],
  ['custard-apple', 'Custard Apple (Sitaphal)', 'सीताफल', 'सीताफळ', '🍏', 'Custard Apple(Sharifa)', MEDIUM],
  ['pear', 'Pear', 'नाशपाती', 'नाशपती', '🍐', 'Pear(Marasebu)', MEDIUM],
  ['kiwi', 'Kiwi', 'कीवी', 'किवी', '🥝', 'Kiwi Fruit', SMALL],
];

const DAIRY: Row[] = [
  ['cow-milk', 'Cow Milk', 'गाय का दूध', 'गाईचे दूध', '🥛', 'Milk', MEDIUM],
  ['buffalo-milk', 'Buffalo Milk', 'भैंस का दूध', 'म्हशीचे दूध', '🥛', 'Milk', MEDIUM],
  ['curd', 'Curd (Dahi)', 'दही', 'दही', '🥣', 'Curd', MEDIUM],
  ['paneer', 'Paneer', 'पनीर', 'पनीर', '🧀', 'Paneer', [0.2, 0.5, 1]],
  ['buttermilk', 'Buttermilk (Chaas)', 'छाछ', 'ताक', '🥛', null, [0.5, 1]],
  ['butter', 'White Butter (Makhan)', 'मक्खन', 'लोणी', '🧈', null, [0.1, 0.25, 0.5]],
  ['ghee', 'Ghee', 'घी', 'तूप', '🍯', 'Ghee', [0.5, 1]],
  ['khoa', 'Khoa (Mawa)', 'खोया', 'खवा', '🧀', null, SMALL],
];

// Sold and shown by the litre.
const LIQUID = new Set(['cow-milk', 'buffalo-milk', 'buttermilk']);

const rows = (category: FreshCategory, list: Row[]): FreshItem[] =>
  list.map(([key, name, hi, mr, emoji, feed, packsKg]) => ({
    key, name, hi, mr, category, emoji, feed, packsKg, liquid: LIQUID.has(key),
  }));

/** In the order a shopper sees them. */
export const FRESH_ITEMS: readonly FreshItem[] = [
  ...rows('veg', VEG), ...rows('fruits', FRUITS), ...rows('dairy', DAIRY),
];

export const FRESH_CATEGORIES: readonly FreshCategory[] = ['veg', 'fruits', 'dairy'];

const BY_KEY = new Map(FRESH_ITEMS.map((i) => [i.key, i]));

export function freshItem(key: string | null | undefined): FreshItem | null {
  return key ? BY_KEY.get(key) ?? null : null;
}

// What a client needs to draw and step a Fresh item, sent with the listing so
// neither the website nor the app keeps a copy of this list.
export interface FreshInfo {
  key: string;
  category: FreshCategory;
  emoji: string;
  hi: string;
  mr: string;
  packsKg: number[];
  liquid: boolean;
}

/**
 * Adds `fresh` to a listing that is one of CropBid's own items; null on any
 * other. An item whose limit was cut below what is already ordered is held
 * below zero (fresh.service), which to a shopper is none left.
 */
export function withFresh<T extends { freshKey?: string | null; remainingQuantity?: number }>(listing: T): T & { fresh: FreshInfo | null } {
  const item = freshItem(listing.freshKey);
  return {
    ...listing,
    ...(item && listing.remainingQuantity != null && { remainingQuantity: Math.max(0, listing.remainingQuantity) }),
    fresh: item
      ? { key: item.key, category: item.category, emoji: item.emoji, hi: item.hi, mr: item.mr, packsKg: item.packsKg, liquid: item.liquid }
      : null,
  };
}
