export type Role = 'admin' | 'pricing' | 'cashier' | 'staff' | 'inventory';

export interface User { id: number; username: string; name: string; role: Role; mustChangePassword: boolean; sessionId: number; lockMinutes: number; locked?: boolean }

export interface LoginResult { user: User; lastLogin: { at: string; ip: string } | null; failedSince: number; newDevice?: boolean }

export interface Rates {
  id: number; g24: number; g22: number; g18: number; s999: number; s925: number; oldG24: number; oldSilver: number;
  setAt: string; setBy: string | null; isToday: boolean;
}

export interface Purity { code: string; label: string; metal: 'Gold' | 'Silver' }
export interface OldPurity extends Purity { touch: number }

export interface Settings {
  shopName: string; address: string; phone: string; gstin: string; gstPct: number; terms: string;
  /** Owner's switches: a pricing employee's discount, or charges lowered below the tag, wait for the owner's approval. */
  approveNonGstDiscount: boolean; approveDiscount: boolean; approveTagCharges: boolean;
}

export interface Meta { purities: Purity[]; oldPurities: OldPurity[]; settings: Settings; rates: Rates | null; today: string }

export type EstStatus = 'rate_review' | 'pending' | 'approved' | 'rejected' | 'billed';

export interface EstimateSummary {
  id: number; estNo: string; status: EstStatus; customerName: string; customerPhone: string; grandTotal: number; netWt: number;
  createdAt: string; createdBy: string; decidedBy: string | null; decidedAt: string | null; rejectReason: string | null;
  revision: number; billNo: string | null; billId: number | null; itemCount: number; specialRate: boolean; rateNote: string | null;
  /** A tagged piece has a lower VA %, making or stone value than its tag. */
  tagLowered: boolean;
  taxable: number; gstAmount: number; nonGstTotal: number; nonGstDiscount: number; discount: number; subTotal: number;
  /** Latest pending-amount request for this estimate (open or rejected), if any. */
  credit: CreditInfo | null;
  /** The customer's balance on other credit bills. */
  customerDues: CustomerDues | null;
}
export interface CreditInfo {
  id: number; status: 'pending' | 'approved' | 'rejected'; billType: BillType; billTotal: number; paidNow: number; pending: number; dueDate: string;
  note: string; decisionNote: string | null; requestedBy: string; decidedBy: string | null; requestedAt: string;
}
export interface CustomerDues { openBalance: number; overdue: number; openBills: number }

export interface Line {
  lineNo: number; productId?: number | null; tag: string | null; description: string; purity: string; purityLabel: string; huid: string | null;
  grossWt: number; stoneWt: number; netWt: number; boardRate?: number | null; rate: number; metalValue: number; vaPct: number; vaAmount: number;
  making: number; stoneAmount: number; amount: number;
  /** For a tagged piece: VA %, making (as an amount) and stone value set on its tag. */
  tagVaPct?: number | null; tagMaking?: number | null; tagStone?: number | null;
}

export interface Totals { gstPct: number; discount: number; subTotal: number; taxable: number; cgst: number; sgst: number; roundOff: number; grandTotal: number; netWt: number }

export interface Estimate extends Totals {
  id: number; estNo: string; status: EstStatus; customerName: string; customerPhone: string; customerAddress: string; customerPan: string | null;
  createdBy: string; createdAt: string; decidedBy: string | null; decidedAt: string | null; rejectReason: string | null; revision: number;
  billNo: string | null; billId: number | null; ratesSetAt: string; items: Line[];
  rateNote: string | null; rateApprovedBy: string | null; rateApprovedAt: string | null;
  /** Extra discount / round-off used only if the cashier bills it as a Non-GST bill. */
  nonGstDiscount: number;
  history: { at: string; action: string; detail: any; user: string }[];
}

export type BillType = 'gst' | 'non_gst';

export interface Bill extends Totals {
  id: number; billNo: string; createdAt: string; estNo: string; customerName: string; customerPhone: string; customerAddress: string;
  customerPan: string | null; seal: string; sealOk: boolean; billType: BillType; pricedBy: string; approvedBy: string; cashier: string; printCount: number;
  items: Line[]; payments: { mode: string; amount: number; reference: string }[];
  /** Credit sale: amount left pending at billing, due date, what is still to pay, approver and later receipts. */
  creditAmount: number; dueDate: string | null; balance: number; creditApprovedBy: string | null;
  receipts: { id: number; receiptNo: string; at: string; amount: number; balanceAfter: number }[];
}

export interface Product {
  id: number; tag: string; name: string; purity: string; purityLabel: string; grossWt: number; stoneWt: number; netWt: number;
  vaPct: number; making: number; huid: string | null; status: 'stock' | 'reserved' | 'sold' | 'withdrawn';
  /** Category (RG, CH …) and its name, the type under it; making per piece or per gram; stone details; RFID tag ID. */
  category: string | null; categoryName: string | null; typeId: number | null; typeName: string | null; metal: string; makingMode: 'fixed' | 'per_g';
  stoneType: string; stonePcs: number; stoneAmount: number; size: string; rfid: string | null; note: string;
  inwardNo: string | null; supplier: string | null; supplierId: number | null; supplierCode: string | null; createdBy: string | null; createdAt: string; tagPrints: number;
  withdrawnAt: string | null; withdrawnBy: string | null; withdrawnReason: string | null;
}
export interface Supplier {
  /** code = tag code printed after the shop name (KANAGA-A1); fixed once the supplier has pieces. */
  id: number; name: string; code: string; phone: string; gstin: string; city: string; note: string; active: boolean; createdAt: string;
  inStock: number; reserved: number; sold: number; withdrawn: number; pieces: number; stockGrossWt: number; inwards: number; lastInward: string | null;
}
export type TagShape = 'rattail' | 'dumbbell' | 'plain';
export interface TagFields { shop: boolean; supplier: boolean; name: boolean; purity: boolean; weights: boolean; stone: boolean; va: boolean; making: boolean; size: boolean; huid: boolean }
export interface TagSettings {
  preset: string; shape: TagShape; widthMm: number; heightMm: number; tailMm: number; tailSide: 'left' | 'right'; fold: boolean; gapMm: number; marginMm: number;
  barcodeFace: 'tail' | 'far'; textSize: 'small' | 'medium' | 'large'; fields: TagFields;
  dpi: 203 | 300; language: 'zpl' | 'tspl'; media: 'gap' | 'mark' | 'printer'; darkness: number; speed: number; offsetXmm: number; offsetYmm: number; rotate180: boolean; copies: number;
  connection: 'pdf' | 'windows' | 'network'; printerName: string; host: string; port: number;
}
export interface TagPreset { key: string; label: string; shape: TagShape; widthMm: number; heightMm: number; tailMm: number; fold: boolean }
export interface ProductType { id: number; name: string; active: boolean; sort: number; pieces?: number }
/** Category (its code starts the tag numbers) with the types under it. */
export interface Category { code: string; name: string; active: boolean; sort: number; types: ProductType[]; inStock: number; pieces: number; lastTag: number | null }
export interface ScanPrice { rate: number; metal: number; va: number; making: number; stone: number; amount: number; gstPct: number; gst: number; total: number; nonGstTotal: number }
export interface ScanResult { product: Product; matchedBy: 'tag' | 'rfid' | 'huid'; available: boolean; price: ScanPrice | null }

// ---------- Old gold buying ----------
export type QuoteStatus = 'pending' | 'approved' | 'rejected' | 'paid' | 'cancelled';
export interface SellerFlag { level: 'bad' | 'warn' | 'info'; text: string }
export interface SellerChecks { sales?: number; sales30?: number; fine30?: number; value30?: number; lastAt?: string | null; openQuotes?: number; flags: SellerFlag[]; checkedAt?: string }
export interface QuoteSummary {
  id: number; quoteNo: string; status: QuoteStatus; sellerName: string; sellerPhone: string; idType: string; idNumber: string;
  fineWt: number; payable: number; goldRate: number; boardGold: number; silverRate: number; boardSilver: number; priceNote: string;
  createdAt: string; pricedAt: string; revision: number; rejectReason: string | null; cancelReason: string | null; decidedAt: string | null;
  createdBy: string; createdById: number; pricedById: number; decidedBy: string | null; itemCount: number; alerts: number; today: boolean;
  voucherNo: string | null; voucherId: number | null;
}
export interface QuoteItem { lineNo: number; description: string; purity: string; purityLabel: string; metal: string; grossWt: number; lessWt: number; netWt: number; touchPct: number; fineWt: number; rate: number; value: number }
export interface Quote extends QuoteSummary {
  sellerAddress: string; grossValue: number; lessCharges: number; sellerPhoto: string; idPhoto: string | null; idNumberFull: string;
  checks: SellerChecks; checksAtPricing: SellerChecks; items: QuoteItem[]; history: { at: string; action: string; detail: any; user: string }[];
}

// ---------- Attendance ----------
export interface AttRecord {
  id: number; day: string; checkInAt: string; inLat: number; inLng: number; inAccuracy: number; inDistance: number | null; hasSelfie: boolean;
  checkOutAt: string | null; outLat: number | null; outLng: number | null; outAccuracy: number | null; outDistance: number | null;
  outManual: boolean; outNote: string | null; outBy: string | null; minutes: number | null;
  /** Timing that applied that day ('HH:MM'), minutes late at check-in and early at check-out (null for old records). */
  schedStart: string | null; schedEnd: string | null; lateMin: number | null; earlyMin: number | null;
}
export interface AttTiming { start: string; end: string; opensAt: string; graceMin: number; customShift: boolean; weekOff: number[]; todayOff: boolean }
export interface AttRules { selfieRequired: boolean; geofence: boolean; radiusM: number; maxAccuracyM: number; locationSet: boolean; label: string }
export interface AttMe { rules: AttRules; timing: AttTiming; today: AttRecord | null; history: AttRecord[]; serverTime: string; date: string; clock: string; distance?: number | null }
