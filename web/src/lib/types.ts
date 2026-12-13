export type Slot = 'morning' | 'evening';

export type Intent =
  | 'skip' | 'extra' | 'temp_qty' | 'ongoing_qty' | 'qty_change' | 'slot_change' | 'ongoing_slot'
  | 'rate' | 'not_received' | 'payment' | 'add_customer' | 'bill' | 'bill_all' | 'query_pending' | 'query_delivery' | 'resume' | 'unknown' | 'agent_ask' | 'agent_chat'
  | 'cancel' | 'undo_last' | 'fix_payment' | 'stop' | 'restart' | 'update_customer' | 'query_customer'
  | 'query_customers' | 'query_list' | 'ask_ai' | 'finalize_bill' | 'add_trade' | 'query_trades' | 'query_briefing' | 'query_help' | 'close_month' | 'app_nav' | 'add_vendor' | 'vendor_payment' | 'query_vendor' | 'query_vendors'
  | 'family_add' | 'family_remove' | 'family_logout'
  | 'bazaar_info' | 'bazaar_which' | 'bazaar_post' | 'bazaar_find' | 'bazaar_pickup' | 'bazaar_undo' | 'bazaar_balance' | 'bazaar_hold'
  | 'bazaar_edit' | 'bazaar_place' | 'bazaar_block' | 'bazaar_unblock' | 'bazaar_report' | 'bazaar_leave' | 'bazaar_alert' | 'bazaar_deal';

export interface Command {
  text?: string;
  intent: Intent;
  missing: string[];
  customer: { id: number; name: string } | null;
  candidates?: { id: number; name: string }[];
  dates?: string[];
  date?: string;
  effective_from?: string | null;
  qty?: number | null;
  slot?: Slot | null;
  purpose?: 'paid' | 'compensation' | null;
  amount?: number | null;
  mode?: 'cash' | 'upi' | null;
  rate?: number | null;
  name?: string | null;
  phone?: string | null;
  all?: boolean;
  delivered?: boolean;
  month?: string;
  billToken?: string;
  from?: string;
  to?: string;
  period?: string | null;
  heardName?: string;
  measure?: 'collected';
  several?: boolean;
  qtyDelta?: number;
  baseQty?: number;
  /** Voice edits: what is being cancelled or changed, in plain words, as read back. */
  target?: 'payment' | 'extra' | 'not_received' | 'qty' | 'slot' | 'rate' | 'any';
  lines?: string[];
  lastBy?: string | null;
  field?: 'phone' | 'name';
  oldValue?: string | null;
  leaving?: boolean;
  /** "...receipt bhej do": the bill is to be sent, not only shown. */
  send?: boolean;
  /** "Clear kar do": the payment is everything due; `due` is what the records said was owed. */
  full?: boolean;
  due?: number;
  /** The customer list: only stopped ones, and whether to read the names out. */
  filter?: 'stopped' | null;
  names?: boolean;
  /** A question no form covers, answered by the AI from the records. */
  answer?: string;
  /** Set when the rules missed the sentence and the AI restated it in Hinglish the rules understood. */
  aiText?: string;
}

export interface Question {
  field: string;
  question: string;
  options: { value: string | number; label: string }[];
  kind?: 'select' | 'number' | 'text' | 'date' | 'place';
  soft?: boolean;
}

export interface Conflict { message: string; date?: string; suggest?: { purpose?: string } }

export interface BillLine { label: string; amount: number; strong?: boolean }
export interface Statement {
  month: string; from: string; to: string; opening: number; payable: number; closing: number;
  warnings: string[]; totals: Record<string, number>;
}
export interface Bill {
  empty?: boolean;
  customer: { id: number; name: string; phone?: string };
  month: string; through: string; partial: boolean;
  statement: Statement; lines: BillLine[]; whatsapp: string; waLink: string;
  /** The receipt PDF; its link carries the bill as it is now. */
  receiptUrl?: string | null; receiptFile?: string; sentAt?: string | null;
  versions: { version: number; closing: number; finalized_by: string; created_at: string }[];
  changedSinceFinal: boolean;
}

/** One customer's line in "sabka hisaab": the month's bill and the receipt to send. */
export interface MonthBillRow {
  id: number; name: string; phone: string | null;
  opening: number; charges: number; paid: number; closing: number; litres: number;
  waLink: string | null; receiptUrl: string | null; receiptFile: string; sentAt: string | null;
}
export interface MonthBills {
  month: string; through: string; partial: boolean; list: MonthBillRow[];
  totals: { customers: number; charges: number; paid: number; due: number; owing: number; noPhone: number; sent: number };
}

export interface CustomerRow { id: number; name: string; phone?: string | null; qty: number | null; slot: Slot | null; rate: number | null; stoppedFrom: string | null; balance: number; since: string }
export interface CustomersReport {
  list: CustomerRow[]; total: number; active: number; morning: number; evening: number;
  litres: { all: number; morning: number; evening: number }; stopped: CustomerRow[]; offToday: string[];
}

export interface PendingRow { id: number; name: string; phone?: string; due: number; running: number; balance: number; lastMonth: string; reminder?: string; waLink?: string | null }

/** One Bazaar post as others see it. The server never sends coordinates, and a number only in `call`. */
export interface Match { id: string; name: string; locality: string; distance: string; litres: string; milk: string; price: string | null; until: string; fat: string | null }

export interface Preview {
  /** Bazaar alert at night: shown, not spoken. */
  quiet?: boolean;
  /** Bazaar: what will be saved, already in words. */
  details?: [string, string][];
  matches?: Match[];
  call?: { name: string; phone: string; label: string };
  command: Command;
  readback: string;
  questions: Question[];
  ready: boolean;
  readOnly: boolean;
  warnings: string[];
  conflicts: Conflict[];
  unresolved?: string;
  /** The words heard, when Sathi wrote them as a fuller instruction (agentLine). */
  heard?: string;
  agentLine?: string;
  /** The language the server's words are in, when it is not Hinglish. */
  lang?: string;
  bill?: Bill;
  bills?: MonthBills;
  pending?: PendingRow[];
  delivery?: DeliveryDay;
  customers?: CustomersReport;
  sales?: SalesReport;
  /** query_list: the customers a question picked out, with the figure it was about. */
  found?: { id: number; name: string; value: string }[];
  /** query_trades: business sales and purchases for the stretch, apart from households. */
  trades?: TradeReport;
  /** Only when the intent is still unknown: why the AI backup did not help. */
  aiStatus?: 'off' | 'unavailable' | 'not-understood';
}

export interface TradeSide { qty: number; amount: number; entries: number; parties: { name: string; qty: number; amount: number }[] }
export interface TradeReport { from: string; to: string; sale: TradeSide; purchase: TradeSide; entries: { id: number; date: string; direction: 'sale' | 'purchase'; party: string; qty: number; rate: number; amount: number }[] }

export interface VendorRow { id: number; name: string; phone: string | null; sold: number; bought: number; received: number; paid: number; soldL: number; boughtL: number; net: number; last: string | null }

export interface SalesRow { id: number; name: string; litres: number; amount: number; days: number; offDays: number; received: number }
export interface SalesReport { from: string; to: string; rows: SalesRow[]; litres: number; amount: number; received: number }

export interface CommitResult {
  ok: boolean; message?: string; error?: string; conflicts?: Conflict[];
  preview?: Preview;
  /** A new Bazaar post: who is already on the other side. */
  next?: Preview;
  /** The save's entry in the family log: "Wapas lo" takes back exactly what it did. */
  undo?: { audit?: number; events: number[]; payments: number[] };
  /** Bazaar alerts just turned on, and this phone has no notifications yet: offer them. */
  offerPush?: boolean;
}

export interface CalendarDay {
  date: string; none?: boolean; litres?: number; qty?: number; regularQty?: number; slot?: Slot; regularSlot?: Slot;
  skip?: boolean; skipBy?: string | null; notReceived?: boolean; rate?: number | null;
  extras?: { qty: number; purpose: 'paid' | 'compensation'; by?: string }[];
}
export interface MonthCalendar { month: string; today: string; start: string; days: CalendarDay[] }

export interface DeliveryItem {
  id: number; name: string; phone?: string; qty: number; regularQty: number; slot: Slot; regularSlot: Slot; notReceived?: boolean;
  extras: { qty: number; purpose: 'paid' | 'compensation'; by?: string }[];
  tags: string[]; total?: number; skipBy?: string;
}
export interface DeliveryDay {
  date: string; morning: DeliveryItem[]; evening: DeliveryItem[]; skipped: DeliveryItem[];
  totals: { morning: number; evening: number };
}

export interface CustomerSummary {
  id: number; name: string; phone?: string; start_date: string; qty: number; slot: Slot; rate: number;
  balance: number; lastMonthDue: number; runningThisMonth: number;
  upcoming: { kind: string; date: string; text: string }[];
  /** No milk from this date until the family restarts it ("Ramesh ko wapas jodo"). */
  stoppedFrom?: string | null;
  stopsOn?: string | null;
}

export interface LedgerEvent {
  id: number; type: string; date: string; qty?: number; slot?: Slot; purpose?: string; source_text?: string; note?: string;
  status: 'confirmed' | 'voided'; recorded_by?: string; voided_by?: string; created_at: string;
}
export interface Payment { id: number; date: string; amount: number; mode: 'cash' | 'upi'; status: string; recorded_by?: string; voided_by?: string }

export interface CustomerDetail {
  summary: CustomerSummary;
  events: LedgerEvent[];
  payments: Payment[];
  rates: { rate: number; effective_from: string }[];
}

export interface Activity { id: number; at: string; actor?: string; action: string; customer_name?: string; undone?: number; detail?: { text?: string; forced?: boolean } }

// GET /api/summary: the home dashboard's numbers, from the same ledger as the bills.
export interface SummaryDay { date: string; litres: number; amount: number; received: number }
export interface Summary {
  today: string;
  milk: { today: number; yesterday: number };
  money: { today: number; yesterday: number };
  days: SummaryDay[];
  month: { from: string; to: string; litres: number; amount: number; received: number };
  pending: { total: number; customers: number };
  customers: { total: number; active: number };
}

export interface AiInfo { enabled: boolean; provider: string | null; model: string | null }
export interface Meta { today: string; version: number; customers?: number; business: string; demoTools: boolean; ai?: AiInfo; voice?: { cloud: boolean; stt?: string; tts?: string; speaker?: string }; agents?: { enabled: boolean; model: string | null }; languages?: string[] }

export interface TaskRow {
  id: number; at: string; actor?: string; intent: Intent; outcome: 'saved' | 'answered' | 'cancelled';
  spoken: number; typed: number; tapped: number; questions: number; retries: number; ms: number; undone: number;
}
export interface TaskSummary {
  total: number; done: number; cancelled: number; voiceOnly: number; medianSeconds: number | null;
  undone: number; testers: number; recent: TaskRow[];
}
