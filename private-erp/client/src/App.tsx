import { useMemo, useState, type DragEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, fileToBase64 } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();
type State = ApiResponse<typeof api, "getState">;
type Rec = State["records"][number];
type ErpUser = State["user"];

/* The session token lives in sessionStorage (gone when the tab closes) and
   is sent in each action body — never a cookie, and never a user/company
   id. The server derives who you are, your company, role and scope from
   the session alone. */
const SESSION_KEY = "erp-session";
let SESSION = "";
try { SESSION = sessionStorage.getItem(SESSION_KEY) ?? ""; } catch { SESSION = ""; }
const auth = () => ({ sessionToken: SESSION });
function setSession(token: string) {
  SESSION = token;
  try { token ? sessionStorage.setItem(SESSION_KEY, token) : sessionStorage.removeItem(SESSION_KEY); } catch { /* private mode */ }
}
/* CSV cells: quote everything and neutralise spreadsheet formulas. */
const csvCell = (v: string | number | null | undefined) => {
  const t = String(v ?? "");
  return `"${(/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replaceAll('"', '""')}"`;
};

/* Standard ERP modules, distilled from public ERP requirements checklists:
   finance, sales, purchasing, inventory, production, HR, CRM, projects —
   plus the owner's own inbound containers and roll usage. */
type ModuleDef = {
  id: string; code: string; name: string; desc: string; doc: string;
  titleLabel: string; partyLabel: string; qtyLabel?: string; amountLabel?: string;
  statuses: string[]; color: string;
};

const MODULES: ModuleDef[] = [
  { id: "containers", code: "INB", name: "Inbound Containers", desc: "Containers arriving, unloading and completed", doc: "container entry", titleLabel: "Container no. / reference", partyLabel: "Supplier / shipping line", qtyLabel: "Containers", statuses: ["Expected", "Arrived", "Unloading", "Completed", "Held"], color: "#d64e12" },
  { id: "rolls", code: "ROL", name: "Roll Usage", desc: "Rolls used each day, e.g. as reported by RFL", doc: "roll usage entry", titleLabel: "Roll / material", partyLabel: "Reported by / line", qtyLabel: "Rolls used", statuses: ["Reported", "Verified"], color: "#a87408" },
  { id: "inventory", code: "INV", name: "Inventory", desc: "Barcode, bin, lot, unit of measure, cycle counts", doc: "stock item", titleLabel: "Item / SKU", partyLabel: "Warehouse / location", qtyLabel: "Stock quantity", amountLabel: "Stock value", statuses: ["In stock", "Low", "Out of stock", "Reserved", "Cycle count"], color: "#127d6b" },
  { id: "purchasing", code: "PUR", name: "Purchasing", desc: "Requisitions, purchase orders, goods received", doc: "purchase order", titleLabel: "PO no. / item", partyLabel: "Supplier", qtyLabel: "Quantity", amountLabel: "Order total", statuses: ["Draft", "Approved", "Ordered", "Received", "Cancelled"], color: "#2563eb" },
  { id: "sales", code: "SAL", name: "Sales", desc: "Quotes, sales orders, delivery and invoices", doc: "sales order", titleLabel: "Order no. / item", partyLabel: "Customer", qtyLabel: "Quantity", amountLabel: "Order total", statuses: ["Quote", "Confirmed", "Shipped", "Invoiced", "Paid", "Cancelled"], color: "#7c3aed" },
  { id: "finance", code: "FIN", name: "Finance", desc: "General finance entries and opening balances", doc: "finance entry", titleLabel: "Invoice / entry", partyLabel: "Account / party", amountLabel: "Amount", statuses: ["Receivable", "Payable", "Expense", "Paid", "Overdue"], color: "#0e7490" },
  { id: "hr", code: "HR", name: "Employees", desc: "Employee master: department, position, salary and allowances", doc: "employee", titleLabel: "Employee name", partyLabel: "Department / role", amountLabel: "Basic salary", statuses: ["Active", "On leave", "Probation", "Left"], color: "#be185d" },
  { id: "crm", code: "CRM", name: "CRM", desc: "Leads, customers and deals pipeline", doc: "lead / deal", titleLabel: "Lead / deal", partyLabel: "Company / contact", amountLabel: "Deal value", statuses: ["New", "Contacted", "Qualified", "Won", "Lost"], color: "#b45309" },
  { id: "production", code: "PRD", name: "Production", desc: "Work orders, roll consumption, waste and variance", doc: "work order", titleLabel: "Work order / product", partyLabel: "Line / team", qtyLabel: "Quantity", statuses: ["Planned", "In progress", "On hold", "Done"], color: "#4d7c0f" },
  { id: "projects", code: "PRJ", name: "Projects", desc: "Project budgets, tasks and delivery", doc: "project", titleLabel: "Project", partyLabel: "Client / owner", amountLabel: "Budget", statuses: ["Planned", "Active", "On hold", "Done"], color: "#334155" },
  { id: "companies", code: "CMP", name: "Companies & Branches", desc: "Companies, branches, warehouses and locations", doc: "company / branch", titleLabel: "Company / branch name", partyLabel: "Type / city", statuses: ["Active", "Dormant", "Closed"], color: "#334155" },
  { id: "departments", code: "DEP", name: "Departments & Positions", desc: "Departments, teams and job positions", doc: "department / position", titleLabel: "Department / position", partyLabel: "Company / manager", qtyLabel: "Headcount", statuses: ["Active", "Frozen", "Closed"], color: "#475569" },
  { id: "currencies", code: "CUR", name: "Currencies", desc: "Currencies and exchange rates", doc: "currency", titleLabel: "Currency code / name", partyLabel: "Base currency", qtyLabel: "Exchange rate", statuses: ["Active", "Inactive"], color: "#0e7490" },
  { id: "taxes", code: "TAX", name: "Tax Rates", desc: "VAT, sales tax and withholding rates you configure", doc: "tax rate", titleLabel: "Tax name", partyLabel: "Country / region", qtyLabel: "Rate %", statuses: ["Active", "Inactive"], color: "#991b1b" },
  { id: "sequences", code: "SEQ", name: "Number Sequences", desc: "Prefixes and next numbers for invoices, orders and more", doc: "number sequence", titleLabel: "Document type", partyLabel: "Prefix", qtyLabel: "Next number", statuses: ["Active", "Paused"], color: "#57534e" },
  { id: "contracts", code: "CTR", name: "Employee Contracts", desc: "Contracts, start and end dates, renewals", doc: "contract", titleLabel: "Employee name", partyLabel: "Contract type / company", amountLabel: "Contract salary", statuses: ["Active", "Expiring", "Expired", "Terminated"], color: "#9d174d" },
  { id: "attendance", code: "ATT", name: "Attendance & Shifts", desc: "Days present, shifts, overtime hours and absences", doc: "attendance entry", titleLabel: "Employee name", partyLabel: "Department / shift", qtyLabel: "Days present", statuses: ["Recorded", "Verified"], color: "#be185d" },
  { id: "leave", code: "LEV", name: "Leave", desc: "Paid and unpaid leave requests and approvals", doc: "leave request", titleLabel: "Employee name", partyLabel: "Leave type", qtyLabel: "Leave days", statuses: ["Pending", "Approved paid", "Approved unpaid", "Rejected"], color: "#db2777" },
  { id: "salary-structures", code: "SAL+", name: "Salary Structures", desc: "Salary components: basic, allowances, deductions", doc: "salary component", titleLabel: "Component name", partyLabel: "Applies to", amountLabel: "Amount / %", statuses: ["Allowance", "Deduction", "Employer cost"], color: "#a21caf" },
  { id: "payroll-runs", code: "PAY", name: "Payroll Runs", desc: "Monthly payroll runs and totals", doc: "payroll run", titleLabel: "Payroll period", partyLabel: "Company / branch", qtyLabel: "Employees", amountLabel: "Total net pay", statuses: ["Draft", "Calculated", "Approved", "Paid"], color: "#86198f" },
  { id: "payslips", code: "PSL", name: "Payslips", desc: "One payslip per employee per period, with full breakdown", doc: "payslip", titleLabel: "Employee name", partyLabel: "Department", amountLabel: "Net pay", statuses: ["Calculated", "Approved", "Paid"], color: "#701a75" },
  { id: "loans", code: "LON", name: "Advances & Loans", desc: "Salary advances, employee loans and installments", doc: "advance / loan", titleLabel: "Employee name", partyLabel: "Type", qtyLabel: "Total amount", amountLabel: "Monthly installment", statuses: ["Active", "Settled", "On hold"], color: "#c026d3" },
  { id: "chart-accounts", code: "COA", name: "Chart of Accounts", desc: "Asset, liability, equity, income and expense accounts", doc: "account", titleLabel: "Account code & name", partyLabel: "Account type", amountLabel: "Opening balance", statuses: ["Active", "Inactive"], color: "#155e75" },
  { id: "journals", code: "JRN", name: "Journal Entries", desc: "Debit and credit lines that drive the trial balance", doc: "journal line", titleLabel: "Journal reference / description", partyLabel: "Account", amountLabel: "Debit", statuses: ["Draft", "Posted", "Reversed"], color: "#164e63" },
  { id: "invoices", code: "INVC", name: "Invoices", desc: "Customer invoices, tax, currency and due dates", doc: "invoice", titleLabel: "Invoice no.", partyLabel: "Customer", amountLabel: "Invoice total", statuses: ["Draft", "Issued", "Part paid", "Paid", "Overdue", "Cancelled"], color: "#0e7490" },
  { id: "bills", code: "BIL", name: "Supplier Bills", desc: "Bills to pay, tax and due dates", doc: "bill", titleLabel: "Bill no.", partyLabel: "Supplier", amountLabel: "Bill total", statuses: ["Draft", "Approved", "Part paid", "Paid", "Overdue", "Cancelled"], color: "#0891b2" },
  { id: "payments", code: "PMT", name: "Payments & Receipts", desc: "Money in and out against invoices and bills", doc: "payment / receipt", titleLabel: "Reference", partyLabel: "Customer / supplier", amountLabel: "Amount", statuses: ["Receipt", "Payment", "Reconciled"], color: "#06b6d4" },
  { id: "expenses", code: "EXP", name: "Expenses", desc: "Operating expenses by category and branch", doc: "expense", titleLabel: "Expense", partyLabel: "Category / branch", amountLabel: "Amount", statuses: ["Pending", "Approved", "Paid", "Rejected"], color: "#0284c7" },
  { id: "bank-accounts", code: "BNK", name: "Bank & Cash", desc: "Bank accounts, cash boxes and balances", doc: "bank / cash account", titleLabel: "Account name", partyLabel: "Bank / branch", amountLabel: "Balance", statuses: ["Active", "Frozen", "Closed"], color: "#0369a1" },
  { id: "quotations", code: "QUO", name: "Quotations", desc: "Quotes and estimates before the order", doc: "quotation", titleLabel: "Quote no. / item", partyLabel: "Customer", qtyLabel: "Quantity", amountLabel: "Quote total", statuses: ["Draft", "Sent", "Accepted", "Rejected", "Expired"], color: "#6d28d9" },
  { id: "pos", code: "POS", name: "Point of Sale", desc: "Retail counter sales, shifts and cash-up", doc: "POS sale / shift", titleLabel: "Receipt / shift", partyLabel: "Store / cashier", qtyLabel: "Items", amountLabel: "Sale total", statuses: ["Open", "Paid", "Refunded", "Shift closed"], color: "#7c3aed" },
  { id: "bom", code: "BOM", name: "Bills of Material", desc: "Recipes and components for manufactured products", doc: "bill of material", titleLabel: "Product", partyLabel: "Components", qtyLabel: "Batch quantity", amountLabel: "Material cost", statuses: ["Draft", "Active", "Obsolete"], color: "#3f6212" },
  { id: "tasks", code: "TSK", name: "Tasks", desc: "Tasks, owners and deadlines", doc: "task", titleLabel: "Task", partyLabel: "Owner / project", statuses: ["To do", "In progress", "Blocked", "Done"], color: "#1e40af" },
  { id: "timesheets", code: "TIM", name: "Timesheets", desc: "Hours by person, project and client", doc: "timesheet", titleLabel: "Person", partyLabel: "Project / client", qtyLabel: "Hours", amountLabel: "Billable amount", statuses: ["Draft", "Submitted", "Approved", "Invoiced"], color: "#1d4ed8" },
  { id: "assets", code: "AST", name: "Assets", desc: "Machines, vehicles, equipment and depreciation", doc: "asset", titleLabel: "Asset name / tag", partyLabel: "Location / owner", amountLabel: "Purchase value", statuses: ["In use", "Idle", "In repair", "Disposed"], color: "#44403c" },
  { id: "maintenance", code: "MNT", name: "Maintenance", desc: "Preventive and breakdown maintenance jobs", doc: "maintenance job", titleLabel: "Job / asset", partyLabel: "Technician / vendor", amountLabel: "Cost", statuses: ["Scheduled", "In progress", "Done", "Overdue"], color: "#78716c" },
  { id: "quality", code: "QLT", name: "Quality Checks", desc: "Inspections, pass/fail and corrective actions", doc: "quality check", titleLabel: "Check / batch", partyLabel: "Inspector / line", qtyLabel: "Quantity checked", statuses: ["Pending", "Passed", "Failed", "Rework"], color: "#15803d" },
  { id: "documents", code: "DOC", name: "Documents", desc: "Documents and attachments with expiry dates", doc: "document", titleLabel: "Document name", partyLabel: "Owner / type", statuses: ["Active", "Expiring", "Expired", "Archived"], color: "#334155" },
  { id: "approvals", code: "APR", name: "Approvals", desc: "Multi-level approvals for spending and changes", doc: "approval request", titleLabel: "Request", partyLabel: "Requested by / approver", amountLabel: "Amount", statuses: ["Pending level 1", "Pending level 2", "Approved", "Rejected"], color: "#b45309" },
  { id: "appointments", code: "APT", name: "Appointments", desc: "Clinic, salon and service appointments", doc: "appointment", titleLabel: "Patient / client", partyLabel: "Doctor / provider", amountLabel: "Fee", statuses: ["Booked", "Confirmed", "Completed", "No-show", "Cancelled"], color: "#0f766e" },
  { id: "students", code: "STU", name: "Students & Classes", desc: "Students, classes, courses and fees", doc: "student / class", titleLabel: "Student / class", partyLabel: "Class / course", amountLabel: "Fees", statuses: ["Enrolled", "Active", "Completed", "Withdrawn"], color: "#0369a1" },
  { id: "reservations", code: "RES", name: "Reservations & Orders", desc: "Restaurant tables, rooms and hospitality bookings", doc: "reservation", titleLabel: "Guest / table / room", partyLabel: "Outlet", qtyLabel: "Guests", amountLabel: "Bill total", statuses: ["Booked", "Seated", "Completed", "No-show", "Cancelled"], color: "#c2410c" },
  { id: "shipments", code: "SHP", name: "Shipments & Delivery", desc: "Outbound shipments, fleets and delivery", doc: "shipment", titleLabel: "Shipment / AWB", partyLabel: "Carrier / destination", qtyLabel: "Packages", amountLabel: "Freight cost", statuses: ["Booked", "In transit", "Delivered", "Delayed", "Returned"], color: "#9a3412" },
  { id: "online-orders", code: "ECM", name: "E-commerce Orders", desc: "Online orders, fulfilment and returns", doc: "online order", titleLabel: "Order no.", partyLabel: "Store / customer", qtyLabel: "Items", amountLabel: "Order total", statuses: ["New", "Picking", "Shipped", "Delivered", "Returned", "Cancelled"], color: "#6d28d9" },
];

const GROUPS: Record<string, string> = {
  containers: "Operations", rolls: "Operations", inventory: "Operations", purchasing: "Operations", sales: "Operations", crm: "Operations", production: "Operations", projects: "Operations",
  quotations: "Operations", pos: "Operations", bom: "Operations", tasks: "Operations", timesheets: "Operations", assets: "Operations", maintenance: "Operations", quality: "Operations", documents: "Operations", approvals: "Operations",
  companies: "Business setup", departments: "Business setup", currencies: "Business setup", taxes: "Business setup", sequences: "Business setup",
  hr: "HR & payroll", contracts: "HR & payroll", attendance: "HR & payroll", leave: "HR & payroll", "salary-structures": "HR & payroll", "payroll-runs": "HR & payroll", payslips: "HR & payroll", loans: "HR & payroll",
  finance: "Finance", "chart-accounts": "Finance", journals: "Finance", invoices: "Finance", bills: "Finance", payments: "Finance", expenses: "Finance", "bank-accounts": "Finance",
  appointments: "Industry", students: "Industry", reservations: "Industry", shipments: "Industry", "online-orders": "Industry",
};
const groupOf = (id: string) => GROUPS[id] ?? "Your entities";

const WIDGETS: { id: string; name: string }[] = [
  { id: "today", name: "Today's operations" },
  { id: "open", name: "Open orders" },
  { id: "money", name: "Money" },
  { id: "stock", name: "Stock" },
  { id: "recent", name: "Recent activity" },
  { id: "counts", name: "Records by module" },
  { id: "alerts", name: "Alerts & approvals" },
];

type CustomField = { id: string; label: string; type: "text" | "number" | "date" };
type Config = {
  modules: { id: string; enabled: boolean; name?: string }[];
  widgets: { id: string; enabled: boolean }[];
  fields: Record<string, CustomField[]>;
  currency: string;
  statuses: Record<string, string[]>;
  role: "Supervisor" | "Admin" | "Viewer";
  version: number;
  history: string[];
  onboarded: boolean;
  template: string;
  customModules: ModuleDef[];
  published: string;
  business: { name: string; size: string; country: string; fiscalStart: string };
  payroll: { workDays: number; hoursPerDay: number; overtimeMultiplier: number; socialPercent: number; taxPercent: number };
  lockedThrough: string;
  permissions: Record<string, string>;
};

/* Metadata-driven entity engine: built-in entities plus any entity a
   supervisor creates by configuration. One definition drives the form,
   list, filters, workflow, import/export and totals — no hard-coding. */
let CUSTOM_MODULES: ModuleDef[] = [];
const allModules = (): ModuleDef[] => [...MODULES, ...CUSTOM_MODULES];

const FINANCE_CORE = ["finance", "chart-accounts", "journals", "invoices", "bills", "payments", "expenses", "bank-accounts"];
const HR_CORE = ["hr", "contracts", "attendance", "leave", "salary-structures", "payroll-runs", "payslips", "loans"];
const SETUP_CORE = ["companies", "departments", "currencies", "taxes", "sequences"];
const TEMPLATES: { id: string; name: string; desc: string; modules: string[]; renames?: Record<string, string> }[] = [
  { id: "small", name: "General small business", desc: "Sales, purchases, stock, invoices, expenses and payroll — start simple, add the rest later", modules: ["sales", "purchasing", "inventory", "invoices", "bills", "payments", "expenses", "crm", ...HR_CORE, "companies", "taxes"] },
  { id: "retail", name: "Retail & POS", desc: "Point of sale, stock, purchasing, branches, finance and payroll", modules: ["pos", "inventory", "purchasing", "sales", "crm", "approvals", "documents", ...FINANCE_CORE, ...HR_CORE, ...SETUP_CORE] },
  { id: "trading", name: "Trading & distribution", desc: "Quotes, sales, purchasing, stock, shipments, finance and payroll", modules: ["crm", "quotations", "sales", "purchasing", "inventory", "shipments", "approvals", ...FINANCE_CORE, ...HR_CORE, ...SETUP_CORE] },
  { id: "manufacturing", name: "Manufacturing", desc: "BOM, work orders, rolls, quality, maintenance, stock, finance and payroll", modules: ["production", "bom", "rolls", "quality", "maintenance", "assets", "inventory", "purchasing", "sales", "approvals", ...FINANCE_CORE, ...HR_CORE, ...SETUP_CORE] },
  { id: "warehouse", name: "Warehouse & logistics", desc: "Inbound containers, daily roll usage, stock, shipments, fleet assets, finance and payroll", modules: ["containers", "rolls", "inventory", "shipments", "purchasing", "production", "assets", "maintenance", "quality", "documents", ...FINANCE_CORE, ...HR_CORE, ...SETUP_CORE] },
  { id: "services", name: "Services & agency", desc: "CRM, quotes, projects, tasks, timesheets, invoicing and payroll", modules: ["crm", "quotations", "projects", "tasks", "timesheets", "sales", "documents", "approvals", ...FINANCE_CORE, ...HR_CORE, ...SETUP_CORE] },
  { id: "construction", name: "Construction & projects", desc: "Projects, tasks, timesheets, materials, equipment, approvals, finance and payroll", modules: ["projects", "tasks", "timesheets", "purchasing", "inventory", "assets", "maintenance", "quality", "documents", "approvals", ...FINANCE_CORE, ...HR_CORE, ...SETUP_CORE], renames: { inventory: "Materials", assets: "Equipment" } },
  { id: "restaurant", name: "Restaurant & hospitality", desc: "Reservations, POS, kitchen stock, purchasing, finance and payroll", modules: ["reservations", "pos", "inventory", "purchasing", "quality", "maintenance", "crm", ...FINANCE_CORE, ...HR_CORE, ...SETUP_CORE], renames: { inventory: "Kitchen stock", crm: "Guests" } },
  { id: "healthcare", name: "Healthcare & clinic", desc: "Appointments, billing, supplies, documents, finance and payroll", modules: ["appointments", "invoices", "inventory", "purchasing", "documents", "quality", "assets", ...FINANCE_CORE, ...HR_CORE, ...SETUP_CORE], renames: { inventory: "Medical supplies" } },
  { id: "education", name: "Education", desc: "Students, classes, fees, documents, finance and payroll", modules: ["students", "invoices", "tasks", "documents", "assets", "maintenance", ...FINANCE_CORE, ...HR_CORE, ...SETUP_CORE] },
  { id: "ecommerce", name: "E-commerce", desc: "Online orders, stock, purchasing, shipments, CRM, finance and payroll", modules: ["online-orders", "inventory", "purchasing", "shipments", "crm", "sales", "documents", ...FINANCE_CORE, ...HR_CORE, ...SETUP_CORE] },
  { id: "standard", name: "Large business — everything", desc: "Every module for a larger or multi-branch business; hide what you do not need", modules: MODULES.map((m) => m.id) },
];

function defaultConfig(): Config {
  return {
    modules: MODULES.map((m) => ({ id: m.id, enabled: true })),
    widgets: WIDGETS.map((w) => ({ id: w.id, enabled: true })),
    fields: {
      inventory: [
        { id: "f-barcode", label: "Barcode", type: "text" },
        { id: "f-bin", label: "Bin", type: "text" },
        { id: "f-lot", label: "Lot / batch", type: "text" },
        { id: "f-uom", label: "Unit of measure", type: "text" },
        { id: "f-reorder", label: "Low-stock level", type: "number" },
      ],
      production: [
        { id: "f-rolls-used", label: "Rolls consumed", type: "number" },
        { id: "f-waste", label: "Waste", type: "number" },
        { id: "f-variance", label: "Variance", type: "number" },
      ],
      hr: [
        { id: "f-position", label: "Position", type: "text" },
        { id: "f-company", label: "Company / branch", type: "text" },
        { id: "f-joining", label: "Joining date", type: "date" },
        { id: "f-allow-housing", label: "Housing allowance", type: "number" },
        { id: "f-allow-transport", label: "Transport allowance", type: "number" },
        { id: "f-allow-other", label: "Other allowances", type: "number" },
        { id: "f-ded-fixed", label: "Fixed monthly deductions", type: "number" },
        { id: "f-eos", label: "End-of-service / gratuity accrued", type: "number" },
        { id: "f-bank", label: "Bank account / IBAN", type: "text" },
      ],
      attendance: [
        { id: "f-ot-hours", label: "Overtime hours", type: "number" },
        { id: "f-absent", label: "Absent days", type: "number" },
        { id: "f-late", label: "Late minutes", type: "number" },
      ],
      contracts: [
        { id: "f-end", label: "Contract end date", type: "date" },
        { id: "f-probation", label: "Probation end", type: "date" },
        { id: "f-eos-rule", label: "End-of-service rule (your wording)", type: "text" },
      ],
      payslips: [
        { id: "f-period", label: "Period (YYYY-MM)", type: "text" },
        { id: "f-basic", label: "Basic salary", type: "number" },
        { id: "f-allowances", label: "Allowances", type: "number" },
        { id: "f-overtime-pay", label: "Overtime pay", type: "number" },
        { id: "f-deductions", label: "Total deductions", type: "number" },
        { id: "f-gross", label: "Gross pay", type: "number" },
      ],
      journals: [
        { id: "f-credit", label: "Credit", type: "number" },
        { id: "f-accttype", label: "Account type (Asset/Liability/Equity/Income/Expense)", type: "text" },
        { id: "f-company", label: "Company / branch", type: "text" },
        { id: "f-currency", label: "Currency", type: "text" },
      ],
      invoices: [
        { id: "f-due", label: "Due date", type: "date" },
        { id: "f-tax", label: "Tax amount", type: "number" },
        { id: "f-currency", label: "Currency", type: "text" },
        { id: "f-rate", label: "Exchange rate", type: "number" },
        { id: "f-company", label: "Company / branch", type: "text" },
      ],
      bills: [
        { id: "f-due", label: "Due date", type: "date" },
        { id: "f-tax", label: "Tax amount", type: "number" },
        { id: "f-currency", label: "Currency", type: "text" },
        { id: "f-rate", label: "Exchange rate", type: "number" },
        { id: "f-company", label: "Company / branch", type: "text" },
      ],
      companies: [
        { id: "f-taxno", label: "Tax / registration no.", type: "text" },
        { id: "f-currency", label: "Currency", type: "text" },
        { id: "f-address", label: "Address", type: "text" },
      ],
      assets: [
        { id: "f-life", label: "Useful life (years)", type: "number" },
        { id: "f-dep", label: "Accumulated depreciation", type: "number" },
        { id: "f-serial", label: "Serial / plate no.", type: "text" },
      ],
      documents: [{ id: "f-expiry", label: "Expiry date", type: "date" }],
      "salary-structures": [
        { id: "f-kind", label: "Fixed amount or % of basic", type: "text" },
        { id: "f-formula", label: "Formula / rule (your wording)", type: "text" },
      ],
    },
    currency: "",
    statuses: {},
    role: "Supervisor",
    version: 1,
    history: [],
    onboarded: false,
    template: "",
    customModules: [],
    published: "",
    business: { name: "", size: "", country: "", fiscalStart: "01-01" },
    payroll: { workDays: 30, hoursPerDay: 8, overtimeMultiplier: 1.5, socialPercent: 0, taxPercent: 0 },
    lockedThrough: "",
    permissions: {},
  };
}

function parseConfig(raw: string | null): Config {
  const base = defaultConfig();
  if (!raw) return base;
  try {
    const c = JSON.parse(raw) as Partial<Config>;
    CUSTOM_MODULES = (c.customModules ?? []).filter((m) => m.id && m.name && !MODULES.some((d) => d.id === m.id));
    const mods = (c.modules ?? []).filter((m) => allModules().some((d) => d.id === m.id));
    for (const d of allModules()) if (!mods.some((m) => m.id === d.id)) mods.push({ id: d.id, enabled: false });
    const wids = (c.widgets ?? []).filter((w) => WIDGETS.some((d) => d.id === w.id));
    for (const d of WIDGETS) if (!wids.some((w) => w.id === d.id)) wids.push({ id: d.id, enabled: true });
    return { ...base, modules: mods, widgets: wids, fields: { ...base.fields, ...(c.fields ?? {}) }, currency: c.currency ?? "", statuses: c.statuses ?? {}, role: c.role ?? "Supervisor", version: c.version ?? 1, history: c.history ?? [], onboarded: c.onboarded ?? false, template: c.template ?? "", customModules: CUSTOM_MODULES, published: c.published ?? "", business: { ...base.business, ...(c.business ?? {}) }, payroll: { ...base.payroll, ...(c.payroll ?? {}) }, lockedThrough: c.lockedThrough ?? "", permissions: c.permissions ?? {} };
  } catch {
    return base;
  }
}

const defOf = (id: string): ModuleDef => allModules().find((m) => m.id === id) ?? MODULES[0]!;
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const fmtDate = (s: string) =>
  new Date(`${s}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const fmtNum = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
const sum = (rows: Rec[], k: "quantity" | "amount") => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
const customOf = (r: Rec): Record<string, string> => { try { return JSON.parse(r.custom) as Record<string, string>; } catch { return {}; } };
const cnum = (r: Rec, k: string) => Number(customOf(r)[k] ?? 0) || 0;
function move<T>(arr: T[], from: number, to: number): T[] {
  if (to < 0 || to >= arr.length || from === to) return arr;
  const next = [...arr];
  const [item] = next.splice(from, 1);
  if (item === undefined) return arr;
  next.splice(to, 0, item);
  return next;
}

function Grip() {
  return (
    <svg width="14" height="20" viewBox="0 0 14 20" aria-hidden="true" className="shrink-0 text-[var(--accent)]">
      {[3, 10, 17].map((y) => [3, 11].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.8" fill="currentColor" />))}
    </svg>
  );
}

type DragState = { kind: string; from: number; over: number } | null;

function dragProps(
  drag: DragState, setDrag: (d: DragState) => void, kind: string, index: number,
  onDrop: (from: number, to: number) => void, enabled: boolean,
) {
  if (!enabled) return {};
  return {
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.effectAllowed = "move";
      /* Firefox refuses to start an HTML5 drag with an empty payload. */
      e.dataTransfer.setData("text/plain", `${kind}:${index}`);
      setDrag({ kind, from: index, over: index });
    },
    onDragOver: (e: DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (drag?.kind === kind && drag.over !== index) setDrag({ ...drag, over: index }); },
    onDrop: (e: DragEvent) => { e.preventDefault(); if (drag?.kind === kind) onDrop(drag.from, index); setDrag(null); },
    onDragEnd: () => setDrag(null),
  };
}
const dragClass = (drag: DragState, kind: string, index: number) =>
  drag?.kind === kind ? (drag.from === index ? "dragging" : drag.over === index ? "drop-target" : "") : "";

function MoveButtons({ label, onEarlier, onLater }: { label: string; onEarlier: () => void; onLater: () => void }) {
  const cls = "min-w-9 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-sm font-bold text-[var(--text)]";
  return (
    <span className="flex gap-1">
      <button type="button" aria-label={`Move ${label} earlier`} className={cls} onClick={onEarlier}>↑</button>
      <button type="button" aria-label={`Move ${label} later`} className={cls} onClick={onLater}>↓</button>
    </span>
  );
}

const inputCls = "field w-full px-3.5 py-2.5 text-base";
const labelCls = "block text-sm font-semibold text-[var(--dim)] mb-1";

export function App() {
  const queryClient = useQueryClient();
  const [token, setToken] = useState(SESSION);
  const state = useQuery({ queryKey: ["state", token], queryFn: () => api.getState(auth()), enabled: !!token, retry: false });
  const [view, setView] = useState<string>("dashboard");
  const [customizing, setCustomizing] = useState(false);
  const [drag, setDrag] = useState<DragState>(null);
  const [notice, setNotice] = useState("");
  const [moduleQuery, setModuleQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState("All areas");

  const configMut = useMutation({
    mutationFn: (json: string) => api.saveConfig({ ...auth(), json }),
    onError: (e) => setNotice(`Layout couldn't be saved: ${e.message}`),
  });

  const rawConfig = useMemo(() => parseConfig(state.data?.config ?? null), [state.data?.config]);
  const accountRole = state.data?.user.role ?? "Viewer";
  const config = useMemo(() => {
    if (accountRole === "Viewer" && rawConfig.published) {
      const pub = parseConfig(rawConfig.published);
      CUSTOM_MODULES = rawConfig.customModules;
      return { ...pub, role: "Viewer" as const, published: rawConfig.published, history: rawConfig.history, version: rawConfig.version, customModules: rawConfig.customModules };
    }
    return { ...rawConfig, role: accountRole };
  }, [rawConfig, accountRole]);
  const records = state.data?.records ?? [];

  const persistCfg = (next: Config) => {
    const json = JSON.stringify(next);
    queryClient.setQueryData<State>(["state", token], (old) => (old ? { ...old, config: json } : old));
    configMut.mutate(json);
  };
  const saveCfg = (next: Config) => {
    const snapshot = JSON.stringify({ ...config, history: [] });
    persistCfg({ ...next, version: config.version + 1, history: [...config.history.slice(-9), snapshot] });
  };
  const undoCfg = () => {
    const last = config.history[config.history.length - 1];
    if (!last) return;
    try {
      const prev = parseConfig(last);
      persistCfg({ ...prev, version: config.version + 1, history: config.history.slice(0, -1) });
    } catch { setNotice("Nothing to undo."); }
  };
  const statusesOf = (id: string) => config.statuses[id]?.length ? config.statuses[id]! : defOf(id).statuses;
  const readOnly = config.role === "Viewer";
  const nameOf = (id: string) => config.modules.find((m) => m.id === id)?.name?.trim() || defOf(id).name;
  const money = (n: number) => (config.currency ? `${config.currency} ` : "") + fmtNum(n);
  const applyTemplate = (t: (typeof TEMPLATES)[number]) => {
    const ids = [...new Set(t.modules)];
    saveCfg({ ...config, onboarded: true, template: t.name,
      modules: [...ids.map((id) => ({ id, enabled: true, name: t.renames?.[id] })),
                ...allModules().filter((m) => !ids.includes(m.id)).map((m) => ({ id: m.id, enabled: false, name: config.modules.find((x) => x.id === m.id)?.name }))] });
  };
  const moduleReadOnly = (id: string) => readOnly || config.permissions[id] === "Read-only" || (config.permissions[id] === "Admin edits only" && config.role !== "Admin");

  if (!token) return <AuthScreen onAuth={(t) => { setSession(t); setToken(t); setView("dashboard"); }} />;
  if (state.isPending) return <div className="min-h-screen bg-[var(--bg)] p-6 text-[var(--dim)]">Loading your ERP…</div>;
  if (state.error || !state.data) return (
    <div className="min-h-screen bg-[var(--bg)] p-6 text-[var(--text)]">
      <p className="font-semibold">{state.error?.message ?? "Couldn't load the ERP."}</p>
      <button type="button" className="btn-primary mt-4" onClick={() => { setSession(""); setToken(""); queryClient.clear(); }}>Log in again</button>
    </div>
  );
  const me = state.data.user;
  const company = state.data.company;
  const allowed = (id: string) => me.role === "Admin" || me.modules.includes("*") || me.modules.includes(id);
  const logOut = async () => {
    try { await api.logOut(auth()); } catch { /* session already gone */ }
    setSession(""); setToken(""); setCustomizing(false); setView("dashboard"); queryClient.clear();
  };

  if (state.data.mfaRequired && !me.mfaEnabled) return (
    <div className="blueprint min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-2xl px-3 pb-16 pt-6 sm:px-6">
        <header className="hero overflow-hidden rounded-[1.75rem] p-6 text-white shadow-xl">
          <p className="text-sm font-bold text-white/60">{company} · {me.name} · {me.role}</p>
          <h1 className="font-display mt-1 text-3xl font-extrabold tracking-tight">One more lock on your account</h1>
          <p className="mt-2 text-sm leading-relaxed text-white/70">Your Admin requires multi-factor authentication for your role. This takes about a minute.</p>
        </header>
        <div className="mt-4">
          <MfaPanel me={me} required onChanged={() => queryClient.invalidateQueries({ queryKey: ["state"] })} />
        </div>
        <button type="button" onClick={() => void logOut()} className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 font-bold">Log out</button>
      </main>
    </div>
  );

  const enabledModules = config.modules.filter((m) => m.enabled && allowed(m.id));
  const hiddenModules = config.modules.filter((m) => !m.enabled && allowed(m.id));
  const enabledWidgets = config.widgets.filter((w) => w.enabled);
  const hiddenWidgets = config.widgets.filter((w) => !w.enabled);
  const SPECIAL = ["dashboard", "ledger", "payroll", "reports", "setup", "security"];
  const activeDef = !SPECIAL.includes(view) && allowed(view) ? defOf(view) : null;

  /* Reordering happens inside the full config arrays, keyed by the visible list. */
  const reorderVisible = <T extends { id: string }>(all: T[], visible: T[], from: number, to: number): T[] => {
    const reordered = move(visible, from, to);
    const hidden = all.filter((x) => !visible.some((v) => v.id === x.id));
    return [...reordered, ...hidden];
  };

  const navItems: { id: string; label: string; show: boolean }[] = [
    { id: "dashboard", label: "Dashboard", show: true },
    { id: "payroll", label: "Payroll", show: allowed("hr") || allowed("payslips") },
    { id: "reports", label: "Reports", show: allowed("invoices") || allowed("journals") || allowed("finance") },
    { id: "ledger", label: "Ledger", show: true },
    { id: "setup", label: "Business setup", show: me.role !== "Viewer" },
    { id: "security", label: "Security & users", show: true },
  ];
  const scopeLabel = [me.branch && `Branch ${me.branch}`, me.department].filter(Boolean).join(" · ");

  return (
    <div className="blueprint min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-[1440px] px-3 pb-20 pt-3 sm:px-6 sm:pt-5 lg:px-8">
        <header className="hero overflow-hidden rounded-[1.75rem] p-5 text-white shadow-xl sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="num text-sm font-semibold text-white/65">
                {new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
                {company ? ` · ${company}` : ""}
              </p>
              <h1 className="font-display mt-1 text-3xl font-extrabold leading-tight tracking-tight sm:text-4xl">
                {activeDef ? nameOf(activeDef.id) : view === "ledger" ? "Operational ledger" : view === "payroll" ? "Payroll" : view === "reports" ? "Finance reports" : view === "setup" ? "Business setup" : view === "security" ? "Security & users" : config.business.name ? `${config.business.name} dashboard` : "Operations dashboard"}
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-white/70">
                {activeDef ? activeDef.desc
                  : view === "security" ? "Who can see what — enforced by the server on every record, not just hidden in the screen."
                  : `${enabledModules.length} modules assigned to you · ${records.length} records in your scope · drag-and-drop, no code, any business size.`}
              </p>
            </div>
            <div className="flex items-center gap-3 rounded-2xl bg-white/10 p-3 pr-4 backdrop-blur">
              <span aria-hidden="true" className="font-display grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[var(--accent)] text-lg font-extrabold text-white">
                {me.name.trim().slice(0, 1).toUpperCase() || "?"}
              </span>
              <div className="min-w-0 leading-tight">
                <p className="truncate font-bold">{me.name}</p>
                <p className="text-xs font-semibold text-white/65">{me.role}{scopeLabel ? ` · ${scopeLabel}` : ""}</p>
              </div>
              <button type="button" onClick={() => void logOut()} className="ml-1 rounded-xl border border-white/30 px-3.5 py-2 text-sm font-bold text-white hover:bg-white/15">
                Log out
              </button>
            </div>
          </div>
          <nav aria-label="ERP sections" className="mt-5 flex flex-wrap gap-2">
            {navItems.filter((n) => n.show).map((n) => (
              <button key={n.id} type="button" aria-current={view === n.id ? "page" : undefined}
                onClick={() => { setView(n.id); if (n.id !== "dashboard") setCustomizing(false); }}
                className={`rounded-full px-4 py-2 text-sm font-bold transition ${view === n.id ? "bg-white text-[var(--ink)] shadow" : "bg-white/10 text-white hover:bg-white/20"}`}>
                {n.label}
              </button>
            ))}
            {view === "dashboard" && !readOnly && (
              <button type="button" onClick={() => setCustomizing((c) => !c)}
                className="rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-extrabold text-white shadow hover:brightness-110">
                {customizing ? "Done customizing" : "✥ Customize"}
              </button>
            )}
          </nav>
        </header>
        {notice && <p role="status" className="card mt-4 px-4 py-3 text-sm font-semibold">{notice}</p>}
        {!me.mfaEnabled && view !== "security" && (
          <section className="card mt-4 flex flex-wrap items-center gap-3 p-4">
            <p className="min-w-52 flex-1 text-sm leading-relaxed">
              <strong className="font-display">MFA is available and off for your account.</strong>{" "}
              Add an authenticator code after your password — about a minute, with recovery codes if you lose the phone.
            </p>
            <button type="button" onClick={() => setView("security")} className="btn-primary">Set up MFA</button>
          </section>
        )}

        {activeDef ? (
          <ModuleView
            key={activeDef.id}
            def={activeDef}
            name={nameOf(activeDef.id)}
            records={records.filter((r) => r.module === activeDef.id)}
            fields={config.fields[activeDef.id] ?? []}
            statuses={statusesOf(activeDef.id)}
            allRecords={records}
            readOnly={moduleReadOnly(activeDef.id)}
            money={money}
            modules={enabledModules.filter((m) => groupOf(m.id) === groupOf(activeDef.id) || m.id === activeDef.id).map((m) => ({ id: m.id, name: nameOf(m.id), code: defOf(m.id).code }))}
            onSwitch={setView}
            scope={{ branch: me.branch, department: me.department }}
          />
        ) : view === "security" ? (
          <SecurityView me={me} company={company} users={state.data.users} audit={state.data.audit} mfaPolicy={state.data.mfaPolicy} mfaRequired={state.data.mfaRequired} />
        ) : view === "payroll" ? (
          <PayrollView records={records} config={config} saveCfg={saveCfg} money={money} readOnly={readOnly} onOpen={setView} />
        ) : view === "reports" ? (
          <ReportsView records={records} config={config} saveCfg={saveCfg} money={money} readOnly={me.role !== "Admin"} onOpen={setView} />
        ) : view === "setup" ? (
          <SetupView records={records} config={config} saveCfg={saveCfg} applyTemplate={applyTemplate} readOnly={readOnly} onOpen={setView} nameOf={nameOf} />
        ) : view === "ledger" ? (
          <LedgerView records={records} audit={state.data?.audit ?? []} nameOf={nameOf} money={money} onOpen={setView} />
        ) : (
          <>
            {!config.onboarded && !readOnly && (
              <TemplatePicker onPick={applyTemplate} onSkip={() => saveCfg({ ...config, onboarded: true })} />
            )}
            {config.onboarded && !config.business.name && !readOnly && (
              <section className="mt-4 hero rounded-[1.5rem] p-5 text-white shadow-lg sm:p-6">
                <h2 className="font-display text-lg font-extrabold">Now for every business — small or large</h2>
                <p className="mt-1 text-sm text-white/70">Payroll, full finance, HR, branches, POS, projects, clinic, restaurant, education, e-commerce and more are in. Pick your business type and size and the right modules switch on.</p>
                <button type="button" onClick={() => setView("setup")} className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 font-extrabold text-white">Set up my business</button>
              </section>
            )}
            {!customizing && !readOnly && (config.modules.find((m) => m.id === "containers")?.enabled || config.modules.find((m) => m.id === "rolls")?.enabled) && <QuickCapture userId={me.id} onDone={() => queryClient.invalidateQueries({ queryKey: ["state"] })} />}
            {readOnly && <p className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-sm text-[var(--dim)]">Viewer account: you can look at everything assigned to you, but only a Supervisor or Admin can add records or change the layout. Ask your Admin if you need more access.</p>}
            {customizing && (
              <section className="mt-4 rounded-xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface)] p-4">
                <h2 className="font-display text-lg font-bold">Make it yours</h2>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  Drag any block by its orange grip to reorder it (or use ↑ ↓ on a phone). Hide modules and widgets you
                  don't use, rename modules, and add your own fields below. Everything saves automatically.
                </p>
                <p className="num mt-2 text-sm text-[var(--dim)]">
                  Layout version {config.version}{config.template ? ` · ${config.template} template` : ""} · published for {config.role}s.
                  Core date, quantity and amount fields stay locked, so dragging things around can never break stock or money totals.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" disabled={config.history.length === 0} onClick={undoCfg} className="rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-semibold disabled:opacity-40">↩ Undo last layout change</button>
                  <button type="button" onClick={() => setCustomizing(false)} className="rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-semibold">Preview</button>
                  <button type="button" onClick={() => saveCfg({ ...config, published: JSON.stringify({ ...config, history: [], published: "" }) })} className="rounded-lg bg-[var(--ink)] px-4 py-2 font-bold text-white">Publish layout</button>
                  {config.published && <button type="button" onClick={() => { const pub = parseConfig(config.published); CUSTOM_MODULES = config.customModules; saveCfg({ ...pub, role: config.role, published: config.published, history: config.history, customModules: config.customModules }); }} className="rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-semibold">Revert to published</button>}
                  <span className="self-center text-sm font-semibold text-[var(--dim)]">{config.published ? "Viewers see the published layout; your edits stay draft until you publish." : "Draft — publish when the layout is ready for viewers."}</span>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {TEMPLATES.map((t) => (
                    <button key={t.id} type="button" onClick={() => applyTemplate(t)}
                      className="rounded-full border border-[var(--border)] bg-[var(--panel)] px-3 py-1.5 text-sm font-semibold">Template: {t.name}</button>
                  ))}
                </div>
                <div className="mt-3 max-w-xs">
                  <label className={labelCls} htmlFor="currency">Currency label (e.g. SAR, $, PKR)</label>
                  <input
                    id="currency" className={inputCls} defaultValue={config.currency} maxLength={8}
                    onBlur={(e) => saveCfg({ ...config, currency: e.target.value.trim() })}
                  />
                </div>
              </section>
            )}

            <section aria-label="Dashboard widgets" className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {enabledWidgets.map((w, i) => (
                <article
                  key={w.id}
                  {...dragProps(drag, setDrag, "widget", i, (f, t) => saveCfg({ ...config, widgets: reorderVisible(config.widgets, enabledWidgets, f, t) }), customizing)}
                  className={`${w.id === "today" ? "md:col-span-2 " : ""}${dragClass(drag, "widget", i)} card p-5`}
                >
                  <div className="mb-3 flex items-center gap-2">
                    {customizing && <Grip />}
                    <h2 className="font-display flex-1 text-sm font-bold uppercase tracking-wide text-[var(--dim)]">
                      {WIDGETS.find((x) => x.id === w.id)?.name}
                    </h2>
                    {customizing && (
                      <>
                        <MoveButtons
                          label={WIDGETS.find((x) => x.id === w.id)?.name ?? w.id}
                          onEarlier={() => saveCfg({ ...config, widgets: reorderVisible(config.widgets, enabledWidgets, i, i - 1) })}
                          onLater={() => saveCfg({ ...config, widgets: reorderVisible(config.widgets, enabledWidgets, i, i + 1) })}
                        />
                        <button type="button" aria-label={`Hide ${WIDGETS.find((x) => x.id === w.id)?.name} widget`}
                          onClick={() => saveCfg({ ...config, widgets: config.widgets.map((x) => x.id === w.id ? { ...x, enabled: false } : x) })}
                          className="min-w-9 rounded-md border border-[var(--border)] px-2 font-bold">×</button>
                      </>
                    )}
                  </div>
                  <WidgetBody id={w.id} records={records} config={config} nameOf={nameOf} money={money} onOpen={setView} />
                </article>
              ))}
              {enabledWidgets.length === 0 && <p className="text-sm text-[var(--dim)]">All widgets are hidden. Tap Customize to bring some back.</p>}
            </section>

            {customizing && hiddenWidgets.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-[var(--dim)]">Hidden widgets:</span>
                {hiddenWidgets.map((w) => (
                  <button key={w.id} type="button"
                    onClick={() => saveCfg({ ...config, widgets: config.widgets.map((x) => x.id === w.id ? { ...x, enabled: true } : x) })}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-sm font-semibold">
                    + {WIDGETS.find((x) => x.id === w.id)?.name}
                  </button>
                ))}
              </div>
            )}

            <h2 className="font-display mt-8 text-lg font-extrabold">Your modules <span className="num text-sm font-semibold text-[var(--dim)]">({enabledModules.length} on · {allModules().length} available)</span></h2>
            {!customizing && (
              <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_200px]">
                <div><label className={labelCls} htmlFor="module-search">Find a module</label>
                <input id="module-search" className={inputCls} value={moduleQuery} placeholder="Payroll, invoices, stock…" onChange={(e) => setModuleQuery(e.target.value)} /></div>
                <div><label className={labelCls} htmlFor="group-filter">Area</label>
                <select id="group-filter" className={inputCls} value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
                  {["All areas", "Operations", "HR & payroll", "Finance", "Business setup", "Industry", "Your entities"].map((g) => <option key={g}>{g}</option>)}
                </select></div>
              </div>
            )}
            <section aria-label="ERP modules" className={`mt-3 grid gap-4 ${customizing ? "sm:grid-cols-2" : "min-[520px]:grid-cols-2"} lg:grid-cols-3 2xl:grid-cols-4`}>
              {(customizing ? enabledModules : enabledModules.filter((m) => (groupFilter === "All areas" || groupOf(m.id) === groupFilter) && (!moduleQuery.trim() || `${nameOf(m.id)} ${defOf(m.id).desc}`.toLowerCase().includes(moduleQuery.trim().toLowerCase())))).map((m) => {
                const i = enabledModules.findIndex((x) => x.id === m.id);
                const def = defOf(m.id);
                const rows = records.filter((r) => r.module === m.id);
                return (
                  <article
                    key={m.id}
                    {...dragProps(drag, setDrag, "module", i, (f, t) => saveCfg({ ...config, modules: reorderVisible(config.modules, enabledModules, f, t) }), customizing)}
                    className={`${dragClass(drag, "module", i)} card module-card p-5`}
                  >
                    <div className="flex items-start gap-2">
                      {customizing && <Grip />}
                      <span className="font-display rounded-md px-2 py-1 text-xs font-extrabold tracking-wider text-white" style={{ background: def.color }}>{def.code}</span>
                      <span className="num ml-auto text-sm font-semibold text-[var(--dim)]">{rows.length} {rows.length === 1 ? "record" : "records"}</span>
                    </div>
                    {customizing ? (
                      <>
                        <label className={`${labelCls} mt-3`} htmlFor={`rename-${m.id}`}>Module name</label>
                        <input id={`rename-${m.id}`} className={inputCls} defaultValue={nameOf(m.id)} maxLength={60}
                          onBlur={(e) => saveCfg({ ...config, modules: config.modules.map((x) => x.id === m.id ? { ...x, name: e.target.value.trim() || undefined } : x) })} />
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <MoveButtons label={nameOf(m.id)}
                            onEarlier={() => saveCfg({ ...config, modules: reorderVisible(config.modules, enabledModules, i, i - 1) })}
                            onLater={() => saveCfg({ ...config, modules: reorderVisible(config.modules, enabledModules, i, i + 1) })} />
                          <button type="button"
                            onClick={() => saveCfg({ ...config, modules: config.modules.map((x) => x.id === m.id ? { ...x, enabled: false } : x) })}
                            className="rounded-md border border-[var(--border)] px-3 py-1 text-sm font-semibold">
                            Hide {nameOf(m.id)}
                          </button>
                        </div>
                      </>
                    ) : (
                      <button type="button" onClick={() => setView(m.id)} className="mt-2 block w-full text-left" aria-label={`Open ${nameOf(m.id)}`}>
                        <span className="font-display block text-base font-bold leading-tight">{nameOf(m.id)}</span>
                        <span className="mt-1 block text-sm leading-snug text-[var(--dim)]">{def.desc}</span>
                        <span className="num mt-2 block text-sm font-bold" style={{ color: def.color }}>
                          {rows.length === 0 ? "Tap to add the first record"
                            : def.qtyLabel ? `${def.qtyLabel}: ${fmtNum(sum(rows, "quantity"))}`
                            : def.amountLabel ? `${def.amountLabel}: ${money(sum(rows, "amount"))}` : "Open →"}
                        </span>
                      </button>
                    )}
                  </article>
                );
              })}
            </section>
            {enabledModules.length === 0 && <p className="mt-3 text-sm text-[var(--dim)]">All modules are hidden. Tap Customize to add some back.</p>}

            {customizing && (
              <>
                {hiddenModules.length > 0 && (
                  <section className="mt-6">
                    <h2 className="font-display text-lg font-extrabold">Module library</h2>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {hiddenModules.map((m) => (
                        <button key={m.id} type="button"
                          onClick={() => saveCfg({ ...config, modules: config.modules.map((x) => x.id === m.id ? { ...x, enabled: true } : x) })}
                          className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-semibold">
                          + Add {nameOf(m.id)}
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                <CustomFieldsEditor config={config} nameOf={nameOf} saveCfg={saveCfg} drag={drag} setDrag={setDrag} />
                <WorkflowEditor config={config} nameOf={nameOf} saveCfg={saveCfg} statusesOf={statusesOf} drag={drag} setDrag={setDrag} />
                <NewEntityEditor config={config} saveCfg={saveCfg} />
                {me.role === "Admin" && <PermissionsEditor config={config} nameOf={nameOf} saveCfg={saveCfg} />}
                <section className="mt-8 card p-5">
                  <h2 className="font-display text-lg font-extrabold">Country rules — please verify locally</h2>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                    Payroll percentages, tax rates, end-of-service rules and fiscal settings here are yours to configure
                    for your country and company. They are not a certified statutory country pack: check them with your
                    local accountant or authority before any legal filing, tax submission or government payroll report.
                  </p>
                </section>
                <button type="button" onClick={() => { const d = defaultConfig(); saveCfg({ ...d, onboarded: true, role: config.role, customModules: config.customModules, modules: [...d.modules, ...config.customModules.map((m) => ({ id: m.id, enabled: true }))] }); }}
                  className="mt-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-semibold text-[var(--dim)]">
                  Reset layout to standard ERP
                </button>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function BigStat({ value, label, sub }: { value: string; label: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <p className="font-display num break-words text-2xl font-extrabold leading-none sm:text-3xl">{value}</p>
      <p className="mt-1 text-sm font-semibold">{label}</p>
      {sub && <p className="text-xs text-[var(--dim)]">{sub}</p>}
    </div>
  );
}

function WidgetBody({ id, records, config, nameOf, money, onOpen }: {
  id: string; records: Rec[]; config: Config;
  nameOf: (id: string) => string; money: (n: number) => string; onOpen: (id: string) => void;
}) {
  const today = todayStr();
  const of = (m: string) => records.filter((r) => r.module === m);
  const empty = (text: string): ReactNode => <p className="text-sm text-[var(--dim)]">{text}</p>;

  if (id === "today") {
    const c = of("containers").filter((r) => r.date === today);
    const r = of("rolls").filter((x) => x.date === today);
    return (
      <div>
        <div className="grid grid-cols-2 gap-4">
          <BigStat value={fmtNum(sum(c, "quantity"))} label="Containers today" sub={c.length ? `${c.length} ${c.length === 1 ? "entry" : "entries"} logged` : "Nothing logged yet today"} />
          <BigStat value={fmtNum(sum(r, "quantity"))} label="Rolls used today" sub={r.length ? `${r.length} ${r.length === 1 ? "entry" : "entries"} logged` : "Nothing logged yet today"} />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => onOpen("containers")} className="rounded-lg bg-[var(--accent)] px-4 py-2 font-bold text-[var(--on-accent)]">Log containers</button>
          <button type="button" onClick={() => onOpen("rolls")} className="rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-bold">Log rolls used</button>
          <DailySummaryButton records={records} />
        </div>
        <p className="mt-3 text-sm text-[var(--dim)]">{dailySummary(records)}</p>
      </div>
    );
  }
  if (id === "open") {
    const po = of("purchasing").filter((r) => !["Received", "Cancelled"].includes(r.status));
    const so = of("sales").filter((r) => !["Paid", "Cancelled"].includes(r.status));
    const wo = of("production").filter((r) => r.status !== "Done");
    if (!po.length && !so.length && !wo.length) return empty("No open purchase, sales or work orders yet.");
    return <div className="grid grid-cols-3 gap-3">
      <BigStat value={String(po.length)} label="Purchase" /><BigStat value={String(so.length)} label="Sales" /><BigStat value={String(wo.length)} label="Work" />
    </div>;
  }
  if (id === "money") {
    const fin = of("finance");
    const recv = sum(fin.filter((r) => r.status === "Receivable" || r.status === "Overdue"), "amount");
    const pay = sum(fin.filter((r) => r.status === "Payable"), "amount");
    if (!fin.length && !of("sales").length) return empty("Add finance entries or sales orders to see receivables and payables here.");
    return <div className="space-y-2 text-sm">
      <p className="flex justify-between gap-2"><span>To receive</span><strong className="num">{money(recv)}</strong></p>
      <p className="flex justify-between gap-2"><span>To pay</span><strong className="num">{money(pay)}</strong></p>
      <p className="flex justify-between gap-2"><span>Sales orders</span><strong className="num">{money(sum(of("sales"), "amount"))}</strong></p>
    </div>;
  }
  if (id === "stock") {
    const inv = of("inventory");
    if (!inv.length) return empty("No stock items yet. Open Inventory to add your first item.");
    const alerts = inv.filter((r) => {
      if (r.status === "Low" || r.status === "Out of stock") return true;
      try { const c = JSON.parse(r.custom) as Record<string, string>; const lvl = Number(c["f-reorder"]); return lvl > 0 && (r.quantity ?? 0) <= lvl; } catch { return false; }
    });
    return <div>
      <BigStat value={fmtNum(sum(inv, "quantity"))} label={`Units across ${inv.length} items`} />
      {alerts.length > 0 && <p className="mt-2 text-sm font-semibold text-[var(--accent)]">{alerts.length} item{alerts.length === 1 ? "" : "s"} low or out of stock</p>}
    </div>;
  }
  if (id === "recent") {
    if (!records.length) return empty("Records you add in any module will show up here.");
    return <ul className="space-y-2">
      {records.slice(0, 5).map((r) => (
        <li key={r.id} className="flex items-baseline gap-2 text-sm">
          <span className="font-display shrink-0 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white" style={{ background: defOf(r.module).color }}>{defOf(r.module).code}</span>
          <span className="min-w-0 flex-1 truncate font-semibold">{r.title}</span>
          <span className="num shrink-0 text-xs text-[var(--dim)]">{fmtDate(r.date)}</span>
        </li>
      ))}
    </ul>;
  }
  if (id === "alerts") {
    const t = todayStr();
    const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const items: { text: string; module: string }[] = [];
    const overdue = [...of("invoices"), ...of("bills")].filter((r) => !["Paid", "Cancelled", "Draft"].includes(r.status) && (customOf(r)["f-due"] ?? "") !== "" && (customOf(r)["f-due"] ?? "9999") < t);
    if (overdue.length) items.push({ text: `${overdue.length} invoice/bill past due date`, module: "invoices" });
    const appr = of("approvals").filter((r) => r.status.startsWith("Pending"));
    if (appr.length) items.push({ text: `${appr.length} approvals waiting`, module: "approvals" });
    const lev = of("leave").filter((r) => r.status === "Pending");
    if (lev.length) items.push({ text: `${lev.length} leave requests pending`, module: "leave" });
    const mnt = of("maintenance").filter((r) => r.status !== "Done" && r.date <= t);
    if (mnt.length) items.push({ text: `${mnt.length} maintenance jobs due`, module: "maintenance" });
    const exp = [...of("contracts"), ...of("documents")].filter((r) => { const d = customOf(r)["f-end"] ?? customOf(r)["f-expiry"] ?? ""; return d >= t && d <= soon; });
    if (exp.length) items.push({ text: `${exp.length} contracts/documents expiring in 30 days`, module: "contracts" });
    const low = of("inventory").filter((r) => r.status === "Low" || r.status === "Out of stock" || (cnum(r, "f-reorder") > 0 && (r.quantity ?? 0) <= cnum(r, "f-reorder")));
    if (low.length) items.push({ text: `${low.length} stock items low or out`, module: "inventory" });
    if (!items.length) return empty("Nothing needs attention: no overdue bills, pending approvals, low stock or expiring contracts.");
    return <ul className="space-y-2">{items.map((x) => (
      <li key={x.text}><button type="button" onClick={() => onOpen(x.module)} className="w-full rounded-lg bg-[var(--panel)] px-3 py-2 text-left text-sm font-semibold">⚠ {x.text}</button></li>
    ))}</ul>;
  }
  const enabled = config.modules.filter((m) => m.enabled);
  const counts = enabled.map((m) => ({ id: m.id, n: of(m.id).length }));
  const max = Math.max(1, ...counts.map((c) => c.n));
  if (!records.length) return empty("A bar for each module appears here as you add records.");
  return <div className="space-y-1.5">
    {counts.filter((c) => c.n > 0).map((c) => (
      <div key={c.id} className="flex items-center gap-2 text-xs">
        <span className="w-28 shrink-0 truncate font-semibold">{nameOf(c.id)}</span>
        <span className="h-3 flex-1 overflow-hidden rounded bg-[var(--panel)]">
          <span className="block h-full rounded" style={{ width: `${(c.n / max) * 100}%`, background: defOf(c.id).color }} />
        </span>
        <span className="num w-6 text-right font-bold">{c.n}</span>
      </div>
    ))}
  </div>;
}

function CustomFieldsEditor({ config, nameOf, saveCfg, drag, setDrag }: {
  config: Config; nameOf: (id: string) => string; saveCfg: (c: Config) => void;
  drag: DragState; setDrag: (d: DragState) => void;
}) {
  const [moduleId, setModuleId] = useState("containers");
  const [label, setLabel] = useState("");
  const [type, setType] = useState<CustomField["type"]>("text");
  const [error, setError] = useState("");
  const fields = config.fields[moduleId] ?? [];
  const setFields = (next: CustomField[]) => saveCfg({ ...config, fields: { ...config.fields, [moduleId]: next } });

  return (
    <section className="mt-8 card p-5">
      <h2 className="font-display text-lg font-extrabold">Your own fields</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">Add extra fields to any module's form — a gate pass number, a batch code, a driver name. Drag them to reorder.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div>
          <label className={labelCls} htmlFor="cf-module">Module</label>
          <select id="cf-module" className={inputCls} value={moduleId} onChange={(e) => setModuleId(e.target.value)}>
            {allModules().map((m) => <option key={m.id} value={m.id}>{nameOf(m.id)}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="cf-label">New field name</label>
          <input id="cf-label" className={inputCls} value={label} maxLength={60} placeholder="e.g. Gate pass no." onChange={(e) => setLabel(e.target.value)} />
        </div>
        <div>
          <label className={labelCls} htmlFor="cf-type">Field type</label>
          <select id="cf-type" className={inputCls} value={type} onChange={(e) => setType(e.target.value as CustomField["type"])}>
            <option value="text">Text</option><option value="number">Number</option><option value="date">Date</option>
          </select>
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-[var(--accent)]">{error}</p>}
      <button type="button" className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 font-bold text-[var(--on-accent)]"
        onClick={() => {
          if (!label.trim()) { setError("Give the field a name first."); return; }
          setError("");
          setFields([...fields, { id: `f${Date.now()}`, label: label.trim(), type }]);
          setLabel("");
        }}>
        Add field to {nameOf(moduleId)}
      </button>
      {fields.length > 0 ? (
        <ul className="mt-4 space-y-2">
          {fields.map((f, i) => (
            <li key={f.id}
              {...dragProps(drag, setDrag, "field", i, (a, b) => setFields(move(fields, a, b)), true)}
              className={`${dragClass(drag, "field", i)} flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--panel)] px-3 py-2`}>
              <Grip />
              <span className="flex-1 font-semibold">{f.label} <span className="text-xs font-normal text-[var(--dim)]">({f.type})</span></span>
              <MoveButtons label={f.label} onEarlier={() => setFields(move(fields, i, i - 1))} onLater={() => setFields(move(fields, i, i + 1))} />
              <button type="button" aria-label={`Remove field ${f.label}`} onClick={() => setFields(fields.filter((x) => x.id !== f.id))}
                className="min-w-9 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 font-bold">×</button>
            </li>
          ))}
        </ul>
      ) : <p className="mt-3 text-sm text-[var(--dim)]">No extra fields on {nameOf(moduleId)} yet.</p>}
    </section>
  );
}

function statusColor(s: string): string {
  if (["Completed", "Verified", "In stock", "Received", "Paid", "Active", "Won", "Done", "Approved", "Passed", "Posted", "Delivered", "Issued", "Accepted", "Completed", "Settled", "Calculated", "Verified", "Receipt", "Reconciled"].includes(s)) return "var(--teal)";
  if (["Held", "Low", "Out of stock", "Overdue", "Lost", "Cancelled", "On hold", "Rejected", "Failed", "Expired", "Delayed", "Blocked", "No-show", "Returned"].includes(s)) return "var(--accent)";
  return "var(--amber)";
}

function ModuleView({ def, name, records, fields, statuses, allRecords, readOnly, money, modules, onSwitch, scope }: {
  def: ModuleDef; name: string; records: Rec[]; fields: CustomField[]; statuses: string[]; allRecords: Rec[]; readOnly: boolean;
  money: (n: number) => string;
  modules: { id: string; name: string; code: string }[]; onSwitch: (id: string) => void;
  scope: { branch: string; department: string };
}) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [sort, setSort] = useState("date");
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<Rec | null>(null);
  const [showForm, setShowForm] = useState(records.length === 0 && !readOnly);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  const [title, setTitle] = useState("");
  const [status, setStatus] = useState(statuses[0] ?? "");
  const [date, setDate] = useState(todayStr());
  const [party, setParty] = useState("");
  const [quantity, setQuantity] = useState("");
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [photo, setPhoto] = useState<File | null>(null);
  const [branch, setBranch] = useState(scope.branch);
  const [department, setDepartment] = useState(scope.department);

  const resetForm = () => {
    setEditing(null); setTitle(""); setStatus(statuses[0] ?? ""); setDate(todayStr());
    setParty(""); setQuantity(""); setAmount(""); setNotes(""); setCustom({}); setFormError("");
    setBranch(scope.branch); setDepartment(scope.department);
  };
  const startEdit = (r: Rec) => {
    setEditing(r); setShowForm(true); setTitle(r.title); setStatus(r.status); setDate(r.date);
    setParty(r.party); setQuantity(r.quantity?.toString() ?? ""); setAmount(r.amount?.toString() ?? "");
    setNotes(r.notes); setBranch(r.branch); setDepartment(r.department);
    try { setCustom(JSON.parse(r.custom) as Record<string, string>); } catch { setCustom({}); }
  };

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        module: def.id, title: title.trim(), status, date, party: party.trim(),
        quantity: quantity.trim() === "" ? null : Number(quantity),
        amount: amount.trim() === "" ? null : Number(amount),
        notes: notes.trim(), custom: JSON.stringify(custom),
        branch: branch.trim(), department: department.trim(),
      };
      if (editing) return await api.updateRecord({ ...auth(), id: editing.id, ...payload });
      const ph = photo ? await fileToBase64(photo) : null;
      return await api.addRecord(ph ? { ...auth(), ...payload, photo: { dataBase64: ph.dataBase64, mimeType: ph.mimeType } } : { ...auth(), ...payload });
    },
    onSuccess: () => { setNotice(editing ? "Record updated." : "Record added."); setPhoto(null); resetForm(); setShowForm(false); },
    onError: (e) => setFormError(e.message),
    onSettled: invalidate,
  });
  const del = useMutation({
    mutationFn: (id: string) => api.deleteRecord({ ...auth(), id }),
    onSuccess: () => { setConfirmDelete(null); setNotice("Record deleted."); },
    onError: (e) => setNotice(e.message),
    onSettled: invalidate,
  });

  const importMut = useMutation({
    mutationFn: (rows: Parameters<typeof api.importRecords>[0]["rows"]) => api.importRecords({ ...auth(), rows }),
    onSuccess: (r) => setNotice(`Imported ${r.imported} rows from your spreadsheet.`),
    onError: (e) => setNotice(`Import failed: ${e.message}`),
    onSettled: invalidate,
  });
  const importFile = async (file: File) => {
    const problem = validateCsvFile(file);
    if (problem) { setNotice(problem); return; }
    try {
      importMut.mutate(mapCsvImport(await file.text(), def.id, statuses, fields));
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "That file could not be imported.");
    }
  };

  const archiveMut = useMutation({
    mutationFn: (r: Rec) => api.updateRecord({ ...auth(), id: r.id, module: r.module, title: r.title, status: r.status, date: r.date, party: r.party, quantity: r.quantity, amount: r.amount, notes: r.notes, branch: r.branch, department: r.department,
      custom: JSON.stringify({ ...customOf(r), _archived: customOf(r)["_archived"] ? "" : "1" }) }),
    onSuccess: () => setNotice("Archive updated."), onError: (e) => setNotice(e.message), onSettled: invalidate,
  });
  const filtered = records.filter((r) =>
    (showArchived || !customOf(r)["_archived"]) &&
    (statusFilter === "All" || r.status === statusFilter) &&
    (!search.trim() || `${r.title} ${r.party} ${r.notes} ${r.status}`.toLowerCase().includes(search.trim().toLowerCase())));
  const sorted = [...filtered].sort((a, b) =>
    sort === "title" ? a.title.localeCompare(b.title)
    : sort === "quantity" ? (b.quantity ?? 0) - (a.quantity ?? 0)
    : sort === "amount" ? (b.amount ?? 0) - (a.amount ?? 0)
    : sort === "oldest" ? a.date.localeCompare(b.date)
    : b.date.localeCompare(a.date));
  const PAGE = 20;
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE));
  const safePage = Math.min(page, pages - 1);
  const visible = sorted.slice(safePage * PAGE, safePage * PAGE + PAGE);

  const exportCsv = async () => {
    /* Re-fetched through the server scope, so an export can never contain
       another company's, branch's or module's records. */
    const { records: scoped } = await api.exportRecords({ ...auth(), module: def.id });
    const blob = new Blob([recordsCsv(def, fields, scoped)], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${def.id}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="mt-4">
      <nav aria-label="Modules" className="flex flex-wrap gap-1.5">
        {modules.map((m) => (
          <button key={m.id} type="button" onClick={() => onSwitch(m.id)}
            className={`rounded-full px-3 py-1.5 text-sm font-semibold ${m.id === def.id ? "bg-[var(--ink)] text-white" : "border border-[var(--border)] bg-[var(--surface)]"}`}>
            {m.name}
          </button>
        ))}
      </nav>
      <p className="mt-3 text-sm text-[var(--dim)]">{def.desc}</p>

      <section className="card mt-4 grid grid-cols-2 gap-4 p-5 sm:grid-cols-3">
        <BigStat value={String(records.length)} label="Records" />
        {def.qtyLabel && <BigStat value={fmtNum(sum(records, "quantity"))} label={def.qtyLabel} sub={`Today: ${fmtNum(sum(records.filter((r) => r.date === todayStr()), "quantity"))}`} />}
        {def.amountLabel && <BigStat value={money(sum(records, "amount"))} label={def.amountLabel} />}
        {!def.qtyLabel && !def.amountLabel && <BigStat value={String(records.filter((r) => r.date === todayStr()).length)} label="Today" />}
      </section>

      <div className="mt-4 flex flex-wrap gap-2">
        {!readOnly && (
        <button type="button" onClick={() => { resetForm(); setShowForm((s) => !s); }}
          className="rounded-lg bg-[var(--accent)] px-4 py-2 font-bold text-[var(--on-accent)]">
          {showForm && !editing ? "Close form" : `+ Add ${def.doc}`}
        </button>)}
        {!readOnly && (
          <label className="cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-semibold">
            Import Excel / CSV
            <input type="file" accept=".csv,text/csv" className="sr-only" aria-label={`Import spreadsheet into ${name}`}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ""; }} />
          </label>
        )}
        <button type="button" onClick={() => setShowArchived((x) => !x)} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-semibold">{showArchived ? "Hide archived" : "Show archived"}</button>
        {records.length > 0 && (
          <button type="button" onClick={() => void exportCsv()} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-semibold">
            Export {name} to CSV
          </button>
        )}
      </div>
      {notice && <p role="status" className="mt-3 text-sm font-semibold text-[var(--teal)]">{notice}</p>}

      {showForm && (
        <form className="mt-3 card p-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) { setFormError(`Enter the ${def.titleLabel.toLowerCase()} first.`); return; }
            if (!date) { setFormError("Pick a date."); return; }
            setFormError(""); save.mutate();
          }}>
          <h2 className="font-display text-base font-extrabold">{editing ? `Edit ${def.doc}` : `New ${def.doc}`}</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls} htmlFor="r-title">{def.titleLabel}</label>
              <input {...FIELDS.addRecord.title} id="r-title" className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div>
              <label className={labelCls} htmlFor="r-party">{def.partyLabel}</label>
              <input {...FIELDS.addRecord.party} id="r-party" className={inputCls} value={party} onChange={(e) => setParty(e.target.value)} />
            </div>
            <div>
              <label className={labelCls} htmlFor="r-date">Date</label>
              <input id="r-date" type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div>
              <label className={labelCls} htmlFor="r-status">Status</label>
              <select id="r-status" className={inputCls} value={status} onChange={(e) => setStatus(e.target.value)}>
                {statuses.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            {def.qtyLabel && (
              <div>
                <label className={labelCls} htmlFor="r-qty">{def.qtyLabel}</label>
                <input {...FIELDS.addRecord.quantity} id="r-qty" type="number" step="any" inputMode="decimal" className={inputCls} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
              </div>
            )}
            {def.amountLabel && (
              <div>
                <label className={labelCls} htmlFor="r-amount">{def.amountLabel}</label>
                <input {...FIELDS.addRecord.amount} id="r-amount" type="number" step="any" inputMode="decimal" className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
            )}
            {fields.map((f) => (
              <div key={f.id}>
                <label className={labelCls} htmlFor={`r-${f.id}`}>{f.label}</label>
                <input id={`r-${f.id}`} type={f.type} step={f.type === "number" ? "any" : undefined} className={inputCls}
                  value={custom[f.id] ?? ""} onChange={(e) => setCustom({ ...custom, [f.id]: e.target.value })} />
              </div>
            ))}
            <div>
              <label className={labelCls} htmlFor="r-link">Linked record (optional)</label>
              <select id="r-link" className={inputCls} value={custom["_link"] ?? ""} onChange={(e) => setCustom({ ...custom, _link: e.target.value })}>
                <option value="">No link</option>
                {allRecords.filter((r) => r.id !== editing?.id).slice(0, 200).map((r) => (
                  <option key={r.id} value={String(r.id)}>{defOf(r.module).code} · {r.title}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls} htmlFor="r-branch">Branch{scope.branch ? " (your assigned branch)" : " (optional)"}</label>
              <input {...FIELDS.addRecord.branch} id="r-branch" className={inputCls} value={branch} disabled={!!scope.branch} onChange={(e) => setBranch(e.target.value)} />
            </div>
            <div>
              <label className={labelCls} htmlFor="r-department">Department{scope.department ? " (your assigned department)" : " (optional)"}</label>
              <input {...FIELDS.addRecord.department} id="r-department" className={inputCls} value={department} disabled={!!scope.department} onChange={(e) => setDepartment(e.target.value)} />
            </div>
            {!editing && <div>
              <label className={labelCls} htmlFor="r-photo">Photo / document image (optional)</label>
              <input id="r-photo" type="file" accept="image/*" className={inputCls} onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
            </div>}
            <div className="sm:col-span-2">
              <label className={labelCls} htmlFor="r-notes">Notes</label>
              <textarea {...FIELDS.addRecord.notes} id="r-notes" className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>
          {formError && <p role="alert" className="mt-2 text-sm font-semibold text-[var(--accent)]">{formError}</p>}
          <div className="mt-3 flex gap-2">
            <button type="submit" disabled={save.isPending} className="rounded-lg bg-[var(--ink)] px-5 py-2 font-bold text-white disabled:opacity-50">
              {save.isPending ? "Saving…" : editing ? "Save changes" : `Save ${def.doc}`}
            </button>
            {editing && <button type="button" onClick={() => { resetForm(); setShowForm(false); }} className="rounded-lg border border-[var(--border)] px-4 py-2 font-semibold">Cancel edit</button>}
          </div>
        </form>
      )}

      {records.length > 0 && (
        <div className="mt-5 grid gap-2 sm:grid-cols-[1fr_170px_170px]">
          <div>
            <label className={labelCls} htmlFor="search">Search {name}</label>
            <input id="search" className={inputCls} value={search} placeholder="Search records…" onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div>
            <label className={labelCls} htmlFor="status-filter">Status filter</label>
            <select id="status-filter" className={inputCls} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="All">All statuses</option>
              {statuses.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="sort">Sort by</label>
            <select id="sort" className={inputCls} value={sort} onChange={(e) => { setSort(e.target.value); setPage(0); }}>
              <option value="date">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="title">Name</option>
              {def.qtyLabel && <option value="quantity">{def.qtyLabel}</option>}
              {def.amountLabel && <option value="amount">{def.amountLabel}</option>}
            </select>
          </div>
        </div>
      )}

      <ul className="mt-4 space-y-2">
        {visible.map((r) => {
          let c: Record<string, string> = {};
          try { c = JSON.parse(r.custom) as Record<string, string>; } catch { /* keep empty */ }
          return (
            <li key={r.id} className="card p-5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display min-w-0 flex-1 font-bold">{r.title}</span>
                <span className="rounded-full px-2.5 py-0.5 text-xs font-extrabold text-white" style={{ background: statusColor(r.status) }}>{r.status}</span>
              </div>
              <p className="num mt-1 text-sm text-[var(--dim)]">
                {[fmtDate(r.date), r.party,
                  r.quantity != null && def.qtyLabel ? `${def.qtyLabel}: ${fmtNum(r.quantity)}` : "",
                  r.amount != null && def.amountLabel ? `${def.amountLabel}: ${money(r.amount)}` : "",
                  r.branch ? `Branch: ${r.branch}` : "", r.department ? `Department: ${r.department}` : "",
                  ...fields.map((f) => c[f.id] ? `${f.label}: ${c[f.id]}` : ""),
                  c["_link"] ? `Linked: ${allRecords.find((x) => String(x.id) === c["_link"])?.title ?? "removed record"}` : "",
                ].filter(Boolean).join(" · ")}
              </p>
              {r.notes && <p className="mt-1 text-sm">{r.notes}</p>}
              {r.photoUrl && <img src={r.photoUrl} alt={`Photo attached to ${r.title}`} className="mt-2 max-h-56 w-full rounded-lg object-cover" />}
              {!readOnly && (<div className="mt-2 flex flex-wrap gap-2">
                <button type="button" onClick={() => startEdit(r)} className="rounded-md border border-[var(--border)] px-3 py-1 text-sm font-semibold">Edit {r.title}</button>
                <button type="button" onClick={() => archiveMut.mutate(r)} className="rounded-md border border-[var(--border)] px-3 py-1 text-sm font-semibold text-[var(--dim)]">{c["_archived"] ? "Unarchive" : "Archive"} {r.title}</button>
                {confirmDelete === r.id ? (
                  <>
                    <button type="button" onClick={() => del.mutate(r.id)} className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm font-bold text-white">Confirm delete</button>
                    <button type="button" onClick={() => setConfirmDelete(null)} className="rounded-md border border-[var(--border)] px-3 py-1 text-sm font-semibold">Keep it</button>
                  </>
                ) : (
                  <button type="button" onClick={() => setConfirmDelete(r.id)} className="rounded-md border border-[var(--border)] px-3 py-1 text-sm font-semibold text-[var(--dim)]">Delete {r.title}</button>
                )}
              </div>)}
            </li>
          );
        })}
      </ul>
      {pages > 1 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" disabled={safePage === 0} onClick={() => setPage(safePage - 1)} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-semibold disabled:opacity-40">← Previous page</button>
          <span className="num text-sm font-semibold">Page {safePage + 1} of {pages} · {sorted.length} records</span>
          <button type="button" disabled={safePage >= pages - 1} onClick={() => setPage(safePage + 1)} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-semibold disabled:opacity-40">Next page →</button>
        </div>
      )}
      {records.length === 0 && !showForm && <p className="mt-4 text-sm text-[var(--dim)]">No records in {name} yet.</p>}
      {records.length > 0 && sorted.length === 0 && <p className="mt-4 text-sm text-[var(--dim)]">No records match that search or status.</p>}
    </div>
  );
}

function dailySummary(records: Rec[]): string {
  const t = todayStr();
  const c = records.filter((r) => r.module === "containers" && r.date === t);
  const r = records.filter((x) => x.module === "rolls" && x.date === t);
  const others = records.filter((x) => x.date === t && x.module !== "containers" && x.module !== "rolls");
  return `Daily summary — ${fmtDate(t)}: ${fmtNum(sum(c, "quantity"))} inbound containers, ${fmtNum(sum(r, "quantity"))} rolls used${others.length ? `, ${others.length} other records logged` : ""}.`;
}

function DailySummaryButton({ records }: { records: Rec[] }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" className="rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-bold"
      onClick={async () => {
        try { await navigator.clipboard.writeText(dailySummary(records)); setCopied(true); }
        catch { setCopied(false); }
      }}>
      {copied ? "Summary copied ✓" : "Copy daily summary"}
    </button>
  );
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = ""; rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/* File-picker guards: wrong type, empty and oversized files are refused
   with a reason before anything is read; the server re-validates rows. */
function validateCsvFile(file: { name: string; size: number; type: string }): string | null {
  if (file.size === 0) return "That file is empty.";
  if (file.size > 2_000_000) return "That file is over 2 MB. Split it into imports of up to 500 rows.";
  if (!/\.csv$/i.test(file.name) && file.type !== "text/csv")
    return "Choose a CSV file. In Excel, use Save As → CSV first.";
  return null;
}

function mapCsvImport(text: string, module: string, statuses: string[], fields: CustomField[], fallbackDate = todayStr()) {
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  if (rows.length < 2) throw new Error("That file needs a header row plus at least one data row.");
  const [, ...data] = rows;
  if (data.length > 500) throw new Error(`That file has ${data.length} data rows; import up to 500 at a time. Nothing was imported.`);
  const num = (raw: string, row: number, label: string) => {
    if (!raw.trim()) return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new Error(`Row ${row}: ${label} “${raw.trim().slice(0, 30)}” is not a number. Nothing was imported.`);
    return n;
  };
  const mapped = data.map((r, i) => ({ r, row: i + 2 })).filter(({ r }) => (r[1] ?? "").trim()).map(({ r, row }) => {
    const date = (r[0] ?? "").trim();
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(`${date}T00:00:00`).getTime())))
      throw new Error(`Row ${row}: date must be a real YYYY-MM-DD date. Nothing was imported.`);
    const title = (r[1] ?? "").trim();
    if (title.length > 160) throw new Error(`Row ${row}: the name is over 160 characters. Nothing was imported.`);
    const status = (r[2] ?? "").trim();
    if (status && !statuses.includes(status))
      throw new Error(`Row ${row}: “${status.slice(0, 40)}” is not a status here (${statuses.join(", ")}). Nothing was imported.`);
    const notes = (r[6 + fields.length] ?? "").trim();
    if (notes.length > 1000) throw new Error(`Row ${row}: notes are over 1,000 characters. Nothing was imported.`);
    return {
      module, date: date || fallbackDate, title,
      status: status || (statuses[0] ?? "New"),
      party: (r[3] ?? "").trim().slice(0, 160),
      quantity: num(r[4] ?? "", row, "quantity"),
      amount: num(r[5] ?? "", row, "amount"),
      custom: JSON.stringify(Object.fromEntries(fields.map((f, j) => [f.id, (r[6 + j] ?? "").trim()]).filter(([, v]) => v))),
      notes,
    };
  });
  if (!mapped.length) throw new Error("No usable rows found. Export this module once to see the exact columns.");
  return mapped;
}

/* One export shape, used by the download and checked directly in tests:
   every cell quoted, spreadsheet formulas neutralised. */
function recordsCsv(def: ModuleDef, fields: CustomField[], rows: Rec[]): string {
  const head = ["Date", def.titleLabel, "Status", def.partyLabel, def.qtyLabel ?? "Quantity", def.amountLabel ?? "Amount", ...fields.map((f) => f.label), "Notes"];
  const lines = rows.map((r) => {
    let c: Record<string, string> = {};
    try { c = JSON.parse(r.custom) as Record<string, string>; } catch { /* keep empty */ }
    return [r.date, r.title, r.status, r.party, r.quantity, r.amount, ...fields.map((f) => c[f.id] ?? ""), r.notes].map(csvCell).join(",");
  });
  return [head.map(csvCell).join(","), ...lines].join("\n");
}

function TemplatePicker({ onPick, onSkip }: { onPick: (t: (typeof TEMPLATES)[number]) => void; onSkip: () => void }) {
  return (
    <section className="mt-4 hero rounded-[1.5rem] p-5 text-white shadow-lg sm:p-6">
      <h2 className="font-display text-lg font-extrabold">Start from a template — no requirements needed</h2>
      <p className="mt-1 text-sm text-white/70">Pick the closest one. A supervisor can drag, hide, rename and extend everything afterwards; nothing here needs an admin, a developer or a bigger edition.</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {TEMPLATES.map((t) => (
          <button key={t.id} type="button" onClick={() => onPick(t)} className="rounded-lg bg-white/10 p-3 text-left hover:bg-white/20">
            <span className="font-display block font-bold">{t.name}</span>
            <span className="mt-0.5 block text-sm text-white/70">{t.desc}</span>
          </button>
        ))}
      </div>
      <button type="button" onClick={onSkip} className="mt-3 text-sm font-semibold text-white/70 underline">Skip, keep everything</button>
    </section>
  );
}

type QueueItem = { module: string; title: string; status: string; date: string; party: string; quantity: number | null; amount: number | null; notes: string; custom: string };
const loadQueue = (userId: string): QueueItem[] => { try { return JSON.parse(localStorage.getItem(`erp-offline-queue-${userId}`) ?? "[]") as QueueItem[]; } catch { return []; } };

function QuickCapture({ onDone, userId }: { onDone: () => void; userId: string }) {
  const [containers, setContainers] = useState("");
  const [rolls, setRolls] = useState("");
  const [ref, setRef] = useState("");
  const [by, setBy] = useState("RFL");
  const [photo, setPhoto] = useState<File | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState<QueueItem[]>(() => loadQueue(userId));

  const setQueue = (q: QueueItem[]) => { localStorage.setItem(`erp-offline-queue-${userId}`, JSON.stringify(q)); setQueued(q); };

  const sync = async () => {
    setBusy(true);
    const remaining: QueueItem[] = [];
    for (const item of queued) {
      try { await api.addRecord({ ...auth(), ...item }); } catch { remaining.push(item); }
    }
    setQueue(remaining);
    setBusy(false);
    setMsg(remaining.length ? "Still no connection — entries stay safely queued on this phone." : "Queued entries synced.");
    onDone();
  };

  const save = async () => {
    const items: QueueItem[] = [];
    const t = todayStr();
    if (containers.trim() !== "" && Number(containers) >= 0)
      items.push({ module: "containers", title: ref.trim() || `Inbound — ${fmtDate(t)}`, status: "Arrived", date: t, party: "", quantity: Number(containers), amount: null, notes: "", custom: "{}" });
    if (rolls.trim() !== "" && Number(rolls) >= 0)
      items.push({ module: "rolls", title: `Rolls used — ${fmtDate(t)}`, status: "Reported", date: t, party: by.trim(), quantity: Number(rolls), amount: null, notes: "", custom: "{}" });
    if (!items.length) { setMsg("Type containers, rolls, or both — then one tap saves the day."); return; }
    setBusy(true);
    try {
      const photoData = photo ? await fileToBase64(photo) : null;
      for (let i = 0; i < items.length; i++) {
        const item = items[i]!;
        await api.addRecord(i === 0 && photoData ? { ...auth(), ...item, photo: { dataBase64: photoData.dataBase64, mimeType: photoData.mimeType } } : { ...auth(), ...item });
      }
      setContainers(""); setRolls(""); setRef(""); setPhoto(null);
      setMsg("Saved. Today's totals below are updated.");
      onDone();
    } catch {
      setQueue([...queued, ...items]);
      setContainers(""); setRolls(""); setRef(""); setPhoto(null);
      setMsg("No connection — saved to the offline queue on this phone. Sync when you are back online.");
    } finally { setBusy(false); }
  };

  return (
    <section aria-label="Quick floor capture" className="card mt-4 border-2 p-5">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="font-display text-lg font-extrabold">Quick log — today</h2>
        <span className="text-sm text-[var(--dim)]">containers and rolls in under 30 seconds</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div>
          <label className={labelCls} htmlFor="q-containers">Containers</label>
          <input id="q-containers" type="number" inputMode="decimal" min="0" className={`${inputCls} num text-2xl font-extrabold`} value={containers} onChange={(e) => setContainers(e.target.value)} placeholder="0" />
        </div>
        <div>
          <label className={labelCls} htmlFor="q-rolls">Rolls used</label>
          <input id="q-rolls" type="number" inputMode="decimal" min="0" className={`${inputCls} num text-2xl font-extrabold`} value={rolls} onChange={(e) => setRolls(e.target.value)} placeholder="0" />
        </div>
        <div>
          <label className={labelCls} htmlFor="q-ref">Container no. (scan or type, optional)</label>
          <input id="q-ref" className={inputCls} value={ref} maxLength={160} onChange={(e) => setRef(e.target.value)} />
        </div>
        <div>
          <label className={labelCls} htmlFor="q-by">Rolls reported by</label>
          <input id="q-by" className={inputCls} value={by} maxLength={160} onChange={(e) => setBy(e.target.value)} />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-[var(--accent)] px-5 py-2.5 font-extrabold text-[var(--on-accent)] disabled:opacity-50">
          {busy ? "Saving…" : "Save today's numbers"}
        </button>
        <label className="cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-semibold">
          {photo ? `Photo: ${photo.name.slice(0, 24)}` : "Add photo"}
          <input type="file" accept="image/*" capture="environment" className="sr-only" aria-label="Attach a photo of the container or rolls"
            onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
        </label>
        {queued.length > 0 && (
          <button type="button" disabled={busy} onClick={() => void sync()} className="rounded-lg border border-[var(--accent)] px-4 py-2 font-bold text-[var(--accent)]">
            Sync {queued.length} queued {queued.length === 1 ? "entry" : "entries"}
          </button>
        )}
      </div>
      {msg && <p role="status" className="mt-2 text-sm font-semibold">{msg}</p>}
    </section>
  );
}

function LedgerView({ records, audit, nameOf, money, onOpen }: {
  records: Rec[]; audit: State["audit"]; nameOf: (id: string) => string; money: (n: number) => string; onOpen: (id: string) => void;
}) {
  const [search, setSearch] = useState("");
  const visible = records.filter((r) => !search.trim() || `${nameOf(r.module)} ${r.title} ${r.party} ${r.status}`.toLowerCase().includes(search.trim().toLowerCase()));
  const exportAll = () => {
    const esc = csvCell;
    const lines = records.map((r) => [r.date, nameOf(r.module), r.title, r.status, r.party, r.quantity, r.amount, r.notes].map(esc).join(","));
    const blob = new Blob([["Date,Module,Record,Status,Party,Quantity,Amount,Notes", ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "erp-ledger.csv"; a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="mt-4">
      <p className="text-sm text-[var(--dim)]">One operational ledger: every record from inventory, purchasing, sales, CRM, production, finance, HR and payroll, projects and every industry module, newest first.</p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <div className="min-w-52 flex-1">
          <label className={labelCls} htmlFor="ledger-search">Search the ledger</label>
          <input id="ledger-search" className={inputCls} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Module, record, supplier…" />
        </div>
        {records.length > 0 && <button type="button" onClick={exportAll} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-semibold">Export ledger to CSV</button>}
      </div>
      {visible.length === 0 ? (
        <p className="mt-4 text-sm text-[var(--dim)]">{records.length ? "Nothing matches that search." : "No records yet — log today's containers and rolls from the dashboard, or add records in any module."}</p>
      ) : (
        <ul className="mt-4 card divide-y divide-[var(--border)] overflow-hidden">
          {visible.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onOpen(r.module)} className="flex w-full flex-wrap items-center gap-2 p-3 text-left" aria-label={`Open ${nameOf(r.module)} for ${r.title}`}>
                <span className="num shrink-0 text-sm text-[var(--dim)]">{fmtDate(r.date)}</span>
                <span className="font-display shrink-0 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white" style={{ background: defOf(r.module).color }}>{defOf(r.module).code}</span>
                <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{r.title}</span><span className="block text-xs text-[var(--dim)]">{nameOf(r.module)} · {r.status}{r.party ? ` · ${r.party}` : ""}</span></span>
                <span className="num shrink-0 font-bold">{r.quantity != null ? fmtNum(r.quantity) : r.amount != null ? money(r.amount) : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <section className="mt-8">
        <h2 className="font-display text-lg font-extrabold">Audit history</h2>
        {audit.length === 0 ? <p className="mt-2 text-sm text-[var(--dim)]">Every create, update, delete, import and layout change will be recorded here.</p> : (
          <ul className="mt-2 card divide-y divide-[var(--border)] overflow-hidden">
            {audit.map((a) => (
              <li key={a.id} className="flex flex-wrap gap-2 p-3 text-sm">
                <span className="num text-[var(--dim)]">{new Date(a.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
                <span className="font-bold capitalize">{a.action}</span>
                <span>{a.entity === "workspace" ? "Layout" : nameOf(a.entity)}{a.detail ? ` — ${a.detail}` : ""}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function WorkflowEditor({ config, nameOf, saveCfg, statusesOf, drag, setDrag }: {
  config: Config; nameOf: (id: string) => string; saveCfg: (c: Config) => void;
  statusesOf: (id: string) => string[]; drag: DragState; setDrag: (d: DragState) => void;
}) {
  const [moduleId, setModuleId] = useState("purchasing");
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const stages = statusesOf(moduleId);
  const setStages = (next: string[]) => saveCfg({ ...config, statuses: { ...config.statuses, [moduleId]: next } });
  return (
    <section className="mt-8 card p-5">
      <h2 className="font-display text-lg font-extrabold">Workflow &amp; approval stages</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">Drag stages into your order, or add an approval step like “Supervisor approved”. The module's form and filters follow immediately.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="wf-module">Workflow module</label>
          <select id="wf-module" className={inputCls} value={moduleId} onChange={(e) => setModuleId(e.target.value)}>
            {allModules().map((m) => <option key={m.id} value={m.id}>{nameOf(m.id)}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="wf-stage">New stage</label>
          <input id="wf-stage" className={inputCls} value={stage} maxLength={60} placeholder="e.g. Supervisor approved" onChange={(e) => setStage(e.target.value)} />
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-[var(--accent)]">{error}</p>}
      <button type="button" className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 font-bold text-[var(--on-accent)]"
        onClick={() => {
          if (!stage.trim()) { setError("Name the stage first."); return; }
          if (stages.includes(stage.trim())) { setError("That stage already exists."); return; }
          setError(""); setStages([...stages, stage.trim()]); setStage("");
        }}>
        Add stage to {nameOf(moduleId)}
      </button>
      <ol className="mt-4 space-y-2">
        {stages.map((st, i) => (
          <li key={st}
            {...dragProps(drag, setDrag, "stage", i, (a, b) => setStages(move(stages, a, b)), true)}
            className={`${dragClass(drag, "stage", i)} flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--panel)] px-3 py-2`}>
            <Grip />
            <span className="num text-sm font-extrabold text-[var(--dim)]">{i + 1}</span>
            <span className="flex-1 font-semibold">{st}</span>
            <MoveButtons label={`stage ${st}`} onEarlier={() => setStages(move(stages, i, i - 1))} onLater={() => setStages(move(stages, i, i + 1))} />
            {stages.length > 1 && (
              <button type="button" aria-label={`Remove stage ${st}`} onClick={() => setStages(stages.filter((x) => x !== st))}
                className="min-w-9 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 font-bold">×</button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function NewEntityEditor({ config, saveCfg }: { config: Config; saveCfg: (c: Config) => void }) {
  const [name, setName] = useState("");
  const [qtyLabel, setQtyLabel] = useState("");
  const [amountLabel, setAmountLabel] = useState("");
  const [error, setError] = useState("");
  const colors = ["#0f766e", "#b91c1c", "#1d4ed8", "#a21caf", "#c2410c", "#3f6212"];
  return (
    <section className="mt-8 card p-5">
      <h2 className="font-display text-lg font-extrabold">New entity — no code</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Vehicles, machines, pallets, quality checks… Create the entity here and it instantly gets a form, list,
        search, filters, workflow stages, custom fields, linked records, import/export and totals, exactly like the built-in modules.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div>
          <label className={labelCls} htmlFor="ne-name">Entity name</label>
          <input id="ne-name" className={inputCls} value={name} maxLength={60} placeholder="e.g. Vehicles" onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className={labelCls} htmlFor="ne-qty">Quantity field (optional)</label>
          <input id="ne-qty" className={inputCls} value={qtyLabel} maxLength={40} placeholder="e.g. Trips" onChange={(e) => setQtyLabel(e.target.value)} />
        </div>
        <div>
          <label className={labelCls} htmlFor="ne-amount">Money field (optional)</label>
          <input id="ne-amount" className={inputCls} value={amountLabel} maxLength={40} placeholder="e.g. Fuel cost" onChange={(e) => setAmountLabel(e.target.value)} />
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-[var(--accent)]">{error}</p>}
      <button type="button" className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 font-bold text-[var(--on-accent)]"
        onClick={() => {
          const clean = name.trim();
          if (!clean) { setError("Name the entity first."); return; }
          const id = `x-${clean.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "entity"}-${Date.now().toString(36)}`;
          const def: ModuleDef = {
            id, code: clean.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || "NEW",
            name: clean, desc: "Your own entity — rename it, add fields and stages any time",
            doc: `${clean.replace(/s$/i, "").toLowerCase()} record`,
            titleLabel: "Name / reference", partyLabel: "Owner / location",
            qtyLabel: qtyLabel.trim() || undefined, amountLabel: amountLabel.trim() || undefined,
            statuses: ["Active", "In progress", "On hold", "Done"],
            color: colors[config.customModules.length % colors.length] ?? "#334155",
          };
          CUSTOM_MODULES = [...config.customModules, def];
          setError(""); setName(""); setQtyLabel(""); setAmountLabel("");
          saveCfg({ ...config, customModules: CUSTOM_MODULES, modules: [...config.modules, { id, enabled: true }] });
        }}>
        Create entity
      </button>
      {config.customModules.length > 0 && (
        <p className="mt-3 text-sm text-[var(--dim)]">Your entities: {config.customModules.map((m) => m.name).join(", ")}. They appear with the other modules above.</p>
      )}
    </section>
  );
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function payrollLine(emp: Rec, records: Rec[], period: string, rules: Config["payroll"], override: { ot?: string; unpaid?: string; extra?: string }) {
  const same = (r: Rec) => r.title.trim().toLowerCase() === emp.title.trim().toLowerCase();
  const att = records.filter((r) => r.module === "attendance" && r.date.startsWith(period) && same(r));
  const lev = records.filter((r) => r.module === "leave" && r.date.startsWith(period) && r.status === "Approved unpaid" && same(r));
  const loan = records.filter((r) => r.module === "loans" && r.status === "Active" && same(r)).reduce((a, r) => a + (r.amount ?? 0), 0);
  const basic = emp.amount ?? 0;
  const allowances = cnum(emp, "f-allow-housing") + cnum(emp, "f-allow-transport") + cnum(emp, "f-allow-other");
  const otHours = override.ot !== undefined ? Number(override.ot) || 0 : att.reduce((a, r) => a + cnum(r, "f-ot-hours"), 0);
  const unpaid = override.unpaid !== undefined ? Number(override.unpaid) || 0 : lev.reduce((a, r) => a + (r.quantity ?? 0), 0) + att.reduce((a, r) => a + cnum(r, "f-absent"), 0);
  const extra = Number(override.extra ?? 0) || 0;
  const workDays = rules.workDays > 0 ? rules.workDays : 30;
  const overtimePay = round2(otHours * (basic / workDays / (rules.hoursPerDay || 8)) * rules.overtimeMultiplier);
  const absence = round2(unpaid * (basic / workDays));
  const social = round2(basic * rules.socialPercent / 100);
  const tax = round2(basic * rules.taxPercent / 100);
  const fixed = cnum(emp, "f-ded-fixed");
  const gross = round2(basic + allowances + overtimePay);
  const deductions = round2(absence + social + tax + fixed + loan + extra);
  return { emp, basic, allowances, otHours, unpaid, extra, overtimePay, absence, social, tax, fixed, loan, gross, deductions, net: round2(gross - deductions) };
}

function PayrollView({ records, config, saveCfg, money, readOnly, onOpen }: {
  records: Rec[]; config: Config; saveCfg: (c: Config) => void; money: (n: number) => string; readOnly: boolean; onOpen: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [period, setPeriod] = useState(todayStr().slice(0, 7));
  const [overrides, setOverrides] = useState<Record<string, { ot?: string; unpaid?: string; extra?: string }>>({});
  const [rules, setRules] = useState(config.payroll);
  const [msg, setMsg] = useState("");
  const employees = records.filter((r) => r.module === "hr" && r.status !== "Left" && !customOf(r)["_archived"]);
  const lines = employees.map((e) => payrollLine(e, records, period, config.payroll, overrides[e.id] ?? {}));
  const totalNet = round2(lines.reduce((a, l) => a + l.net, 0));
  const slips = records.filter((r) => r.module === "payslips" && customOf(r)["f-period"] === period);

  const run = useMutation({
    mutationFn: () => api.importRecords({ ...auth(), rows: [
      { module: "payroll-runs", title: `Payroll ${period}`, status: "Calculated", date: `${period}-01`, party: config.business.name, quantity: lines.length, amount: totalNet, notes: `Gross ${fmtNum(lines.reduce((a, l) => a + l.gross, 0))}, deductions ${fmtNum(lines.reduce((a, l) => a + l.deductions, 0))}`, custom: "{}" },
      ...lines.map((l) => ({
        module: "payslips", title: l.emp.title, status: "Calculated", date: `${period}-01`, party: l.emp.party, quantity: null, amount: l.net, branch: l.emp.branch, department: l.emp.department,
        notes: `Overtime ${fmtNum(l.otHours)}h, unpaid days ${fmtNum(l.unpaid)}, absence ${fmtNum(l.absence)}, social ${fmtNum(l.social)}, tax ${fmtNum(l.tax)}, fixed ${fmtNum(l.fixed)}, loans/advances ${fmtNum(l.loan)}, other ${fmtNum(l.extra)}`,
        custom: JSON.stringify({ "f-period": period, "f-basic": String(l.basic), "f-allowances": String(l.allowances), "f-overtime-pay": String(l.overtimePay), "f-deductions": String(l.deductions), "f-gross": String(l.gross) }),
      })),
    ] }),
    onSuccess: () => setMsg(`Payroll ${period} calculated: ${lines.length} payslips, total net pay ${money(totalNet)}.`),
    onError: (e) => setMsg(e.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["state"] }),
  });

  const exportSlips = () => {
    const esc = csvCell;
    const rows = slips.map((r) => { const c = customOf(r); return [period, r.title, r.party, c["f-basic"], c["f-allowances"], c["f-overtime-pay"], c["f-gross"], c["f-deductions"], r.amount, r.status, r.notes].map(esc).join(","); });
    const blob = new Blob([["Period,Employee,Department,Basic,Allowances,Overtime pay,Gross,Deductions,Net pay,Status,Breakdown", ...rows].join("\n")], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `payroll-${period}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };

  return (
    <div className="mt-4 space-y-4">
      <p className="text-sm text-[var(--dim)]">Basic salary and allowances come from Employees, overtime and absences from Attendance, unpaid days from Leave, and installments from Advances &amp; Loans. Adjust any line before you run it.</p>
      <section className="card p-5">
        <h2 className="font-display text-lg font-extrabold">Your payroll rules</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">Configurable for your country and company — not a certified statutory pack. Verify percentages and end-of-service rules locally before legal filing. Social and tax percentages apply to basic salary.</p>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {([["workDays", "Work days / month"], ["hoursPerDay", "Hours / day"], ["overtimeMultiplier", "Overtime ×"], ["socialPercent", "Social insurance %"], ["taxPercent", "Income tax %"]] as const).map(([k, label]) => (
            <div key={k}><label className={labelCls} htmlFor={`pr-${k}`}>{label}</label>
              <input id={`pr-${k}`} type="number" step="any" className={inputCls} value={rules[k]} disabled={readOnly}
                onChange={(e) => setRules({ ...rules, [k]: Number(e.target.value) || 0 })} /></div>
          ))}
        </div>
        {!readOnly && <button type="button" onClick={() => { saveCfg({ ...config, payroll: rules }); setMsg("Payroll rules saved."); }} className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-bold">Save payroll rules</button>}
      </section>

      <section className="card border-2 p-5">
        <div className="flex flex-wrap items-end gap-3">
          <div><label className={labelCls} htmlFor="pay-period">Payroll period</label>
            <input id="pay-period" type="month" className={inputCls} value={period} onChange={(e) => { setPeriod(e.target.value); setOverrides({}); }} /></div>
          <BigStat value={money(totalNet)} label={`Total net pay · ${lines.length} employees`} />
        </div>
        {employees.length === 0 ? (
          <div className="mt-3"><p className="text-sm text-[var(--dim)]">No employees yet. Add employees with basic salary and allowances first.</p>
          <button type="button" onClick={() => onOpen("hr")} className="mt-2 rounded-lg bg-[var(--accent)] px-4 py-2 font-bold text-[var(--on-accent)]">Add employees</button></div>
        ) : (
          <ul className="mt-4 space-y-3">
            {lines.map((l) => (
              <li key={l.emp.id} className="rounded-lg border border-[var(--border)] bg-[var(--panel)] p-3">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-display flex-1 font-bold">{l.emp.title}</span>
                  <span className="num font-extrabold">Net {money(l.net)}</span>
                </div>
                <p className="num mt-1 text-sm text-[var(--dim)]">Basic {money(l.basic)} + allowances {money(l.allowances)} + overtime {money(l.overtimePay)} = gross {money(l.gross)} · deductions {money(l.deductions)} (absence {fmtNum(l.absence)}, social {fmtNum(l.social)}, tax {fmtNum(l.tax)}, fixed {fmtNum(l.fixed)}, loans {fmtNum(l.loan)})</p>
                <div className="mt-2 grid gap-2 sm:grid-cols-3">
                  {([["ot", "Overtime hours", l.otHours], ["unpaid", "Unpaid days", l.unpaid], ["extra", "Other deduction", l.extra]] as const).map(([k, label, val]) => (
                    <div key={k}><label className={labelCls} htmlFor={`pay-${l.emp.id}-${k}`}>{label} — {l.emp.title}</label>
                      <input id={`pay-${l.emp.id}-${k}`} type="number" step="any" className={inputCls} disabled={readOnly}
                        value={overrides[l.emp.id]?.[k] ?? String(val)}
                        onChange={(e) => setOverrides({ ...overrides, [l.emp.id]: { ...overrides[l.emp.id], [k]: e.target.value } })} /></div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        {msg && <p role="status" className="mt-3 text-sm font-semibold">{msg}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {!readOnly && employees.length > 0 && (
            <button type="button" disabled={run.isPending} className="rounded-lg bg-[var(--accent)] px-5 py-2.5 font-extrabold text-[var(--on-accent)] disabled:opacity-50"
              onClick={() => slips.length ? setMsg(`Payroll ${period} already has ${slips.length} payslips. Delete or archive them in Payslips before re-running, so nobody is paid twice.`) : run.mutate()}>
              {run.isPending ? "Calculating…" : `Run payroll ${period}`}
            </button>
          )}
          {slips.length > 0 && <button type="button" onClick={exportSlips} className="rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-bold">Export payroll {period} to CSV</button>}
          {["hr", "attendance", "leave", "loans", "payslips", "payroll-runs"].map((m) => (
            <button key={m} type="button" onClick={() => onOpen(m)} className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-semibold">{defOf(m).name}</button>
          ))}
        </div>
      </section>
    </div>
  );
}

function ReportsView({ records, config, saveCfg, money, readOnly, onOpen }: {
  records: Rec[]; config: Config; saveCfg: (c: Config) => void; money: (n: number) => string; readOnly: boolean; onOpen: (id: string) => void;
}) {
  const [lock, setLock] = useState(config.lockedThrough);
  const [msg, setMsg] = useState("");
  const of = (m: string) => records.filter((r) => r.module === m && !customOf(r)["_archived"]);
  const journals = of("journals").filter((r) => r.status !== "Reversed");
  const accounts = new Map<string, { debit: number; credit: number; type: string }>();
  for (const j of journals) {
    const key = j.party || "Unassigned account";
    const a = accounts.get(key) ?? { debit: 0, credit: 0, type: customOf(j)["f-accttype"] ?? "" };
    a.debit += j.amount ?? 0; a.credit += cnum(j, "f-credit"); if (customOf(j)["f-accttype"]) a.type = customOf(j)["f-accttype"]!;
    accounts.set(key, a);
  }
  const byType = (t: string) => [...accounts.values()].filter((a) => a.type.toLowerCase() === t.toLowerCase());
  const income = byType("Income").reduce((a, x) => a + x.credit - x.debit, 0);
  const expense = byType("Expense").reduce((a, x) => a + x.debit - x.credit, 0);
  const aging = (rows: Rec[]) => {
    const buckets = [0, 0, 0, 0];
    for (const r of rows) {
      const d = customOf(r)["f-due"] || r.date;
      const days = Math.floor((Date.now() - new Date(`${d}T00:00:00`).getTime()) / 86400000);
      const i = days <= 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : 3;
      buckets[i] = (buckets[i] ?? 0) + (r.amount ?? 0);
    }
    return buckets;
  };
  const recv = of("invoices").filter((r) => ["Issued", "Part paid", "Overdue"].includes(r.status));
  const pay = of("bills").filter((r) => ["Approved", "Part paid", "Overdue"].includes(r.status));
  const row = (label: string, value: number) => (
    <p key={label} className="flex justify-between gap-2 border-b border-[var(--border)] py-1.5 text-sm last:border-0"><span>{label}</span><strong className="num">{money(round2(value))}</strong></p>
  );
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      <section className="card p-5">
        <h2 className="font-display text-lg font-extrabold">Profit &amp; loss</h2>
        <p className="mt-1 text-xs text-[var(--dim)]">From journal lines typed Income and Expense, plus your operating documents below it — kept separate so nothing is double-counted.</p>
        <div className="mt-2">{row("Income (journals)", income)}{row("Expenses (journals)", expense)}{row("Net profit (journals)", income - expense)}</div>
        <div className="mt-3">{row("Invoices issued", sum(of("invoices").filter((r) => r.status !== "Cancelled" && r.status !== "Draft"), "amount"))}
          {row("POS sales", sum(of("pos").filter((r) => r.status === "Paid" || r.status === "Shift closed"), "amount"))}
          {row("Supplier bills", sum(of("bills").filter((r) => r.status !== "Cancelled" && r.status !== "Draft"), "amount"))}
          {row("Operating expenses", sum(of("expenses").filter((r) => r.status === "Approved" || r.status === "Paid"), "amount"))}
          {row("Payroll net pay", sum(of("payroll-runs"), "amount"))}</div>
      </section>
      <section className="card p-5">
        <h2 className="font-display text-lg font-extrabold">Balance sheet summary</h2>
        <div className="mt-2">
          {row("Assets", byType("Asset").reduce((a, x) => a + x.debit - x.credit, 0))}
          {row("Liabilities", byType("Liability").reduce((a, x) => a + x.credit - x.debit, 0))}
          {row("Equity", byType("Equity").reduce((a, x) => a + x.credit - x.debit, 0))}
          {row("Bank & cash balances", sum(of("bank-accounts"), "amount"))}
          {row("Receivables open", sum(recv, "amount"))}
          {row("Payables open", sum(pay, "amount"))}
          {row("Stock value", sum(of("inventory"), "amount"))}
        </div>
      </section>
      <section className="card p-5">
        <h2 className="font-display text-lg font-extrabold">Trial balance</h2>
        {accounts.size === 0 ? <p className="mt-2 text-sm text-[var(--dim)]">Post journal lines with an account, debit/credit and account type, and the trial balance builds itself.</p> : (
          <div className="mt-2">
            {[...accounts.entries()].map(([name, a]) => (
              <p key={name} className="flex flex-wrap justify-between gap-2 border-b border-[var(--border)] py-1.5 text-sm last:border-0">
                <span className="font-semibold">{name}{a.type ? <span className="font-normal text-[var(--dim)]"> · {a.type}</span> : ""}</span>
                <span className="num">Dr {fmtNum(round2(a.debit))} · Cr {fmtNum(round2(a.credit))}</span></p>
            ))}
            {row("Total debits", journals.reduce((a, j) => a + (j.amount ?? 0), 0))}
            {row("Total credits", journals.reduce((a, j) => a + cnum(j, "f-credit"), 0))}
          </div>
        )}
        <button type="button" onClick={() => onOpen("journals")} className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-bold">Open journal entries</button>
      </section>
      <section className="card p-5">
        <h2 className="font-display text-lg font-extrabold">Aging</h2>
        {(["Receivables", "Payables"] as const).map((label) => (
          <div key={label} className="mt-2"><h3 className="text-sm font-extrabold">{label}</h3>
            {aging(label === "Receivables" ? recv : pay).map((v, i) => row(`${label} ${["not due", "1–30 days", "31–60 days", "60+ days"][i]}`, v))}
          </div>
        ))}
        <h2 className="font-display mt-5 text-lg font-extrabold">Period lock</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">Finance and payroll records dated on or before this day cannot be added or changed. {config.lockedThrough ? `Currently locked through ${fmtDate(config.lockedThrough)}.` : "No period is locked."}</p>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <div><label className={labelCls} htmlFor="lock-date">Lock through</label>
            <input id="lock-date" type="date" className={inputCls} value={lock} disabled={readOnly} onChange={(e) => setLock(e.target.value)} /></div>
          {!readOnly && <button type="button" onClick={() => { saveCfg({ ...config, lockedThrough: lock }); setMsg(lock ? `Period locked through ${fmtDate(lock)}.` : "Period lock removed."); }} className="rounded-lg bg-[var(--ink)] px-4 py-2 font-bold text-white">Save period lock</button>}
        </div>
        {msg && <p role="status" className="mt-2 text-sm font-semibold">{msg}</p>}
      </section>
    </div>
  );
}

function SetupView({ records, config, saveCfg, applyTemplate, readOnly, onOpen, nameOf }: {
  records: Rec[]; config: Config; saveCfg: (c: Config) => void; applyTemplate: (t: (typeof TEMPLATES)[number]) => void;
  readOnly: boolean; onOpen: (id: string) => void; nameOf: (id: string) => string;
}) {
  const [biz, setBiz] = useState(config.business);
  const [currency, setCurrency] = useState(config.currency);
  const [msg, setMsg] = useState("");
  const download = (name: string, text: string) => {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    a.download = name; a.click(); URL.revokeObjectURL(a.href);
  };
  return (
    <div className="mt-4 space-y-4">
      <section className="card p-5">
        <h2 className="font-display text-lg font-extrabold">Company profile</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div><label className={labelCls} htmlFor="biz-name">Business name</label>
            <input id="biz-name" className={inputCls} value={biz.name} maxLength={100} disabled={readOnly} onChange={(e) => setBiz({ ...biz, name: e.target.value })} /></div>
          <div><label className={labelCls} htmlFor="biz-size">Business size</label>
            <select id="biz-size" className={inputCls} value={biz.size} disabled={readOnly} onChange={(e) => setBiz({ ...biz, size: e.target.value })}>
              <option value="">Choose…</option><option>Solo / micro</option><option>Small (up to 50 people)</option><option>Medium (50–250)</option><option>Large / multi-branch</option>
            </select></div>
          <div><label className={labelCls} htmlFor="biz-country">Country</label>
            <input id="biz-country" className={inputCls} value={biz.country} maxLength={60} disabled={readOnly} onChange={(e) => setBiz({ ...biz, country: e.target.value })} /></div>
          <div><label className={labelCls} htmlFor="biz-fiscal">Fiscal year starts (MM-DD)</label>
            <input id="biz-fiscal" className={inputCls} value={biz.fiscalStart} maxLength={5} disabled={readOnly} onChange={(e) => setBiz({ ...biz, fiscalStart: e.target.value })} /></div>
          <div><label className={labelCls} htmlFor="biz-currency">Base currency label</label>
            <input id="biz-currency" className={inputCls} value={currency} maxLength={8} disabled={readOnly} onChange={(e) => setCurrency(e.target.value)} /></div>
        </div>
        {!readOnly && <button type="button" onClick={() => { saveCfg({ ...config, business: biz, currency: currency.trim() }); setMsg("Business profile saved."); }} className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 font-extrabold text-[var(--on-accent)]">Save business profile</button>}
        {msg && <p role="status" className="mt-2 text-sm font-semibold">{msg}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {SETUP_CORE.map((m) => <button key={m} type="button" onClick={() => onOpen(m)} className="rounded-full border border-[var(--border)] bg-[var(--panel)] px-3 py-1.5 text-sm font-semibold">{nameOf(m)} ({records.filter((r) => r.module === m).length})</button>)}
        </div>
      </section>
      <section className="hero rounded-[1.5rem] p-5 text-white shadow-lg sm:p-6">
        <h2 className="font-display text-lg font-extrabold">Pick your business type</h2>
        <p className="mt-1 text-sm text-white/70">Each template switches on the right modules (payroll and finance included) and renames a few to your industry's words. Records are never deleted, and drag-and-drop customization still changes everything afterwards.</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {TEMPLATES.map((t) => (
            <button key={t.id} type="button" disabled={readOnly} onClick={() => { applyTemplate(t); setMsg(`${t.name} template applied — ${new Set(t.modules).size} modules on.`); }}
              className={`rounded-lg p-3 text-left ${config.template === t.name ? "bg-[var(--accent)]" : "bg-white/10 hover:bg-white/20"}`}>
              <span className="font-display block font-bold">{t.name}{config.template === t.name ? " ✓" : ""}</span>
              <span className="mt-0.5 block text-sm text-white/70">{t.desc}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="card p-5">
        <h2 className="font-display text-lg font-extrabold">Backup</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">Export the whole configuration and every record as one file, or restore a configuration (modules, fields, workflows, rules) from a backup. Restoring never overwrites records.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => download(`erp-backup-${todayStr()}.json`, JSON.stringify({ exportedAt: new Date().toISOString(), config, records }, null, 2))}
            className="rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-bold">Export full backup</button>
          {!readOnly && <label className="cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2 font-bold">
            Restore configuration
            <input type="file" accept=".json,application/json" className="sr-only" aria-label="Restore configuration from a backup file"
              onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
                if (f.size === 0 || f.size > 5_000_000 || !/\.json$/i.test(f.name)) { setMsg("Choose an ERP backup JSON file under 5 MB."); return; }
                try {
                  const parsed = JSON.parse(await f.text()) as { config?: unknown };
                  saveCfg(parseConfig(JSON.stringify(parsed.config ?? parsed)));
                  setMsg("Configuration restored from backup.");
                } catch { setMsg("That file is not a valid ERP backup."); }
              }} />
          </label>}
        </div>
      </section>
    </div>
  );
}

function PermissionsEditor({ config, nameOf, saveCfg }: { config: Config; nameOf: (id: string) => string; saveCfg: (c: Config) => void }) {
  const [moduleId, setModuleId] = useState("payslips");
  return (
    <section className="mt-8 card p-5">
      <h2 className="font-display text-lg font-extrabold">Permissions per module</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">Lock sensitive modules like payslips to Admin edits, or make a module read-only. Viewers can never edit anything.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div><label className={labelCls} htmlFor="perm-module">Permission module</label>
          <select id="perm-module" className={inputCls} value={moduleId} onChange={(e) => setModuleId(e.target.value)}>
            {allModules().map((m) => <option key={m.id} value={m.id}>{nameOf(m.id)}</option>)}
          </select></div>
        <div><label className={labelCls} htmlFor="perm-level">Who can edit {nameOf(moduleId)}</label>
          <select id="perm-level" className={inputCls} value={config.permissions[moduleId] ?? "Supervisor and Admin"}
            onChange={(e) => saveCfg({ ...config, permissions: { ...config.permissions, [moduleId]: e.target.value } })}>
            <option>Supervisor and Admin</option><option>Admin edits only</option><option>Read-only</option>
          </select></div>
      </div>
      {Object.entries(config.permissions).filter(([, v]) => v !== "Supervisor and Admin").length > 0 && (
        <p className="mt-2 text-sm text-[var(--dim)]">Restricted: {Object.entries(config.permissions).filter(([, v]) => v !== "Supervisor and Admin").map(([k, v]) => `${nameOf(k)} (${v})`).join(", ")}.</p>
      )}
    </section>
  );
}

/* ── Login / sign-up ───────────────────────────────────────────────────
   Accounts are real: the server hashes passwords (salted PBKDF2), rate-
   limits logins, and decides company, role and scope from the session.
   Nothing in this screen can grant access by itself. */
function AuthScreen({ onAuth }: { onAuth: (token: string) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [company, setCompany] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [challenge, setChallenge] = useState("");
  const [code, setCode] = useState("");

  const submit = useMutation({
    mutationFn: async () => mode === "signup"
      ? { ...(await api.signUp({ company: company.trim(), name: name.trim(), email: email.trim(), password })), mfaChallenge: "" }
      : await api.logIn({ email: email.trim(), password }),
    onSuccess: (r) => { if (r.mfaChallenge) { setChallenge(r.mfaChallenge); setPassword(""); } else onAuth(r.sessionToken); },
    onError: (e) => setError(e.message),
  });
  const verify = useMutation({
    mutationFn: () => api.verifyMfaLogin({ mfaChallenge: challenge, code: code.trim() }),
    onSuccess: (r) => onAuth(r.sessionToken),
    onError: (e) => setError(e.message),
  });

  if (challenge) return (
    <div className="blueprint min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-md px-3 pb-16 pt-8 sm:px-6">
        <section className="card p-6 sm:p-8" aria-label="Multi-factor authentication">
          <p className="text-sm font-bold text-[var(--dim)]">Password accepted — one more step</p>
          <h1 className="font-display mt-1 text-2xl font-extrabold tracking-tight">Enter your MFA code</h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            Open your authenticator app and enter the current 6-digit code. Lost the phone?
            Enter one of your one-time recovery codes instead. Each code works only once.
          </p>
          <form className="mt-5 space-y-4" onSubmit={(e) => {
            e.preventDefault();
            if (code.trim().length < 6) { setError("Enter the 6-digit code or a recovery code."); return; }
            setError(""); verify.mutate();
          }}>
            <div>
              <label className={labelCls} htmlFor="mfa-login-code">MFA or recovery code</label>
              <input {...FIELDS.verifyMfaLogin.code} id="mfa-login-code" className={`${inputCls} num text-center text-xl font-bold tracking-[0.2em]`}
                value={code} autoComplete="one-time-code" autoFocus onChange={(e) => setCode(e.target.value)} />
            </div>
            {error && <p role="alert" className="rounded-xl bg-[var(--danger-bg)] px-4 py-3 text-sm font-semibold text-[var(--danger)]">{error}</p>}
            <button type="submit" disabled={verify.isPending} className="btn-primary w-full disabled:opacity-50">
              {verify.isPending ? "Checking…" : "Verify and log in"}
            </button>
            <button type="button" onClick={() => { setChallenge(""); setCode(""); setError(""); }}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--panel)] px-4 py-2.5 font-bold">
              Back to log in
            </button>
          </form>
          <p className="mt-4 text-xs leading-relaxed text-[var(--dim)]">This sign-in attempt expires in 5 minutes. Repeated wrong codes lock the account for 15 minutes.</p>
        </section>
      </main>
    </div>
  );

  return (
    <div className="blueprint min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto grid w-full max-w-6xl gap-5 px-3 pb-16 pt-4 sm:px-6 sm:pt-8 lg:grid-cols-[1.05fr_1fr] lg:items-stretch">
        <section className="hero overflow-hidden rounded-[1.75rem] p-6 text-white shadow-xl sm:p-9">
          <p className="text-sm font-bold text-white/60">One ERP, every business — small or large</p>
          <h1 className="font-display mt-2 text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl">
            Your whole business,<br />shaped by drag<br />and drop.
          </h1>
          <p className="mt-4 max-w-md leading-relaxed text-white/70">
            Payroll, finance, stock, sales, containers, rolls, clinic, restaurant, e-commerce and more —
            44 modules you rearrange without code, on phone, tablet or desktop.
          </p>
          <ul className="mt-7 space-y-3 text-sm">
            {[
              ["Only your data", "Every company is isolated on the server. Guessing or changing a record ID gets “not found”, never another company's record."],
              ["Assigned access", "Admins give each person a role, modules, branch and department. Lists, totals, reports and exports follow the same scope."],
              ["Protected accounts", "Strong passwords, TOTP multi-factor authentication with recovery codes, login lockout, expiring sessions and a full audit history."],
            ].map(([t, d]) => (
              <li key={t} className="flex gap-3 rounded-2xl bg-white/10 p-4">
                <span aria-hidden="true" className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[var(--accent)] font-extrabold text-white">✓</span>
                <span><strong className="font-display block">{t}</strong><span className="text-white/70">{d}</span></span>
              </li>
            ))}
          </ul>
        </section>

        <section className="card p-6 sm:p-8" aria-label={mode === "signup" ? "Create your company account" : "Log in"}>
          <div className="grid grid-cols-2 gap-1 rounded-2xl bg-[var(--panel)] p-1" role="tablist" aria-label="Login or sign up">
            {([["signup", "Create company"], ["login", "Log in"]] as const).map(([m, label]) => (
              <button key={m} type="button" role="tab" aria-selected={mode === m}
                onClick={() => { setMode(m); setError(""); }}
                className={`rounded-xl px-3 py-2.5 font-extrabold transition ${mode === m ? "bg-[var(--ink)] text-white shadow" : "text-[var(--dim)]"}`}>
                {label}
              </button>
            ))}
          </div>
          <h2 className="font-display mt-6 text-2xl font-extrabold tracking-tight">
            {mode === "signup" ? "Start your company workspace" : "Welcome back"}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            {mode === "signup"
              ? "You become the Admin. Your company's records, layout and users stay separate from every other company. The first company created here also keeps the ERP data already in this workspace."
              : "Log in with the account your Admin gave you. You will see only your assigned modules, branch and department."}
          </p>
          <form className="mt-5 space-y-4" onSubmit={(e) => {
            e.preventDefault();
            if (mode === "signup" && !company.trim()) { setError("Enter your company name."); return; }
            if (mode === "signup" && !name.trim()) { setError("Enter your name."); return; }
            if (!email.trim()) { setError("Enter your email address."); return; }
            if (!password) { setError("Enter your password."); return; }
            setError(""); submit.mutate();
          }}>
            {mode === "signup" && (<>
              <div>
                <label className={labelCls} htmlFor="auth-company">Company name</label>
                <input {...FIELDS.signUp.company} id="auth-company" className={inputCls} value={company} autoComplete="organization" onChange={(e) => setCompany(e.target.value)} />
              </div>
              <div>
                <label className={labelCls} htmlFor="auth-name">Your name</label>
                <input {...FIELDS.signUp.name} id="auth-name" className={inputCls} value={name} autoComplete="name" onChange={(e) => setName(e.target.value)} />
              </div>
            </>)}
            <div>
              <label className={labelCls} htmlFor="auth-email">Email</label>
              <input {...FIELDS.signUp.email} id="auth-email" type="email" className={inputCls} value={email} autoComplete="email" inputMode="email" onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div>
              <label className={labelCls} htmlFor="auth-password">Password</label>
              <div className="flex gap-2">
                {mode === "signup"
                  ? <input {...FIELDS.signUp.password} id="auth-password" type={show ? "text" : "password"} className={inputCls} value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
                  : <input {...FIELDS.logIn.password} id="auth-password" type={show ? "text" : "password"} className={inputCls} value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />}
                <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide password" : "Show password"}
                  className="shrink-0 rounded-xl border border-[var(--border)] bg-[var(--panel)] px-3.5 text-sm font-bold">
                  {show ? "Hide" : "Show"}
                </button>
              </div>
              {mode === "signup" && <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">At least 12 characters with lowercase, uppercase, a number and a symbol. It is stored only as a salted hash — nobody can read it back.</p>}
            </div>
            {error && <p role="alert" className="rounded-xl bg-[var(--danger-bg)] px-4 py-3 text-sm font-semibold text-[var(--danger)]">{error}</p>}
            <button type="submit" disabled={submit.isPending} className="btn-primary w-full disabled:opacity-50">
              {submit.isPending ? "Please wait…" : mode === "signup" ? "Create company & Admin account" : "Log in securely"}
            </button>
          </form>
          <p className="mt-5 text-xs leading-relaxed text-[var(--dim)]">
            Repeated failed logins lock the account for 15 minutes. Sessions expire after 12 hours.
            No system can promise to stop every possible attack — the Security screen inside lists exactly
            what is enforced here and what a production deployment adds.
          </p>
        </section>
      </main>
    </div>
  );
}

/* TOTP MFA enrolment and reset. The manual key and otpauth URI appear
   once, MFA switches on only after a verified code, and recovery codes
   stay on screen until the user says they saved them. */
function MfaPanel({ me, required, onChanged }: { me: ErpUser; required: boolean; onChanged: () => void }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [recovery, setRecovery] = useState<string[]>([]);
  const [msg, setMsg] = useState("");
  const [copied, setCopied] = useState("");
  const copy = async (label: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(label); } catch { setCopied(""); }
  };
  const begin = useMutation({
    mutationFn: () => api.beginMfaEnrollment({ ...auth(), password }),
    onSuccess: (r) => { setSetup(r); setPassword(""); setMsg(""); },
    onError: (e) => setMsg(e.message),
  });
  const confirm = useMutation({
    mutationFn: () => api.confirmMfaEnrollment({ ...auth(), code: code.trim() }),
    onSuccess: (r) => { setRecovery(r.recoveryCodes); setSetup(null); setCode(""); setMsg(""); },
    onError: (e) => setMsg(e.message),
  });
  const disable = useMutation({
    mutationFn: () => api.disableMfa({ ...auth(), password, code: code.trim() }),
    onSuccess: () => { setPassword(""); setCode(""); onChanged(); },
    onError: (e) => setMsg(e.message),
  });

  if (recovery.length) return (
    <section className="card p-5 sm:p-6" aria-label="MFA recovery codes">
      <h2 className="font-display text-lg font-extrabold">MFA is on — save your recovery codes</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        These ten codes are shown <strong>once</strong>. Each logs you in one time if you lose your phone.
        Keep them somewhere safe and offline — the server stores only hashes, so nobody can show them again.
      </p>
      <ul className="num mt-4 grid grid-cols-2 gap-2 text-center font-bold sm:grid-cols-5">
        {recovery.map((c) => <li key={c} className="rounded-xl bg-[var(--panel)] px-2 py-3 text-sm">{c}</li>)}
      </ul>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => void copy("codes", recovery.join("\n"))} className="rounded-xl border border-[var(--border)] bg-[var(--panel)] px-4 py-2.5 font-bold">
          {copied === "codes" ? "Recovery codes copied ✓" : "Copy recovery codes"}
        </button>
        <button type="button" onClick={() => { setRecovery([]); onChanged(); }} className="btn-primary">I saved these — continue</button>
      </div>
    </section>
  );

  return (
    <section className="card p-5 sm:p-6" aria-label="Multi-factor authentication">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-display flex-1 text-lg font-extrabold">Multi-factor authentication (MFA)</h2>
        <span className={`rounded-full px-3 py-1 text-xs font-extrabold text-white ${me.mfaEnabled ? "bg-[var(--teal)]" : "bg-[var(--accent)]"}`}>
          {me.mfaEnabled ? "ON" : required ? "REQUIRED" : "OFF"}
        </span>
      </div>
      {msg && <p role="alert" className="mt-3 rounded-xl bg-[var(--danger-bg)] px-4 py-3 text-sm font-semibold text-[var(--danger)]">{msg}</p>}
      {me.mfaEnabled ? (
        <>
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            Logging in asks for your password, then a single-use code from your authenticator app
            (or a recovery code). To turn MFA off or set it up on a new phone, prove both factors:
          </p>
          <form className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={(e) => {
            e.preventDefault();
            if (!password || code.trim().length < 6) { setMsg("Enter your password and a current MFA or recovery code."); return; }
            setMsg(""); disable.mutate();
          }}>
            <div>
              <label className={labelCls} htmlFor="mfa-off-password">Your password</label>
              <input {...FIELDS.disableMfa.password} id="mfa-off-password" type="password" className={inputCls} value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />
            </div>
            <div>
              <label className={labelCls} htmlFor="mfa-off-code">MFA or recovery code</label>
              <input {...FIELDS.disableMfa.code} id="mfa-off-code" className={`${inputCls} num`} value={code} autoComplete="one-time-code" onChange={(e) => setCode(e.target.value)} />
            </div>
            <button type="submit" disabled={disable.isPending} className="rounded-xl border border-[var(--border)] bg-[var(--panel)] px-4 py-2.5 font-extrabold disabled:opacity-50">
              {disable.isPending ? "Checking…" : "Turn MFA off / reset"}
            </button>
          </form>
          {required && <p className="mt-2 text-sm text-[var(--dim)]">Your role must use MFA, so after a reset you will set it up again before seeing any records.</p>}
        </>
      ) : setup ? (
        <>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed">
            <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).</li>
            <li>Add an account with this manual key — or tap the setup link on the phone that has the app.</li>
            <li>Enter the 6-digit code it shows. MFA switches on only when that code checks out.</li>
          </ol>
          <p className="num mt-4 break-all rounded-2xl bg-[var(--panel)] p-4 text-center text-base font-extrabold tracking-widest">
            {setup.secret.replace(/(.{4})/g, "$1 ").trim()}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => void copy("key", setup.secret)} className="rounded-xl border border-[var(--border)] bg-[var(--panel)] px-4 py-2.5 text-sm font-bold">
              {copied === "key" ? "Manual key copied ✓" : "Copy manual key"}
            </button>
            <a href={setup.otpauthUri} className="inline-flex min-h-11 items-center rounded-xl border border-[var(--border)] bg-[var(--panel)] px-4 text-sm font-bold">
              Open in authenticator app
            </a>
            <button type="button" onClick={() => void copy("uri", setup.otpauthUri)} className="rounded-xl border border-[var(--border)] bg-[var(--panel)] px-4 py-2.5 text-sm font-bold">
              {copied === "uri" ? "Setup link copied ✓" : "Copy otpauth setup link"}
            </button>
          </div>
          <form className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end" onSubmit={(e) => {
            e.preventDefault();
            if (!/^\d{6}$/.test(code.trim())) { setMsg("Enter the 6-digit code from your authenticator."); return; }
            setMsg(""); confirm.mutate();
          }}>
            <div>
              <label className={labelCls} htmlFor="mfa-setup-code">6-digit code from your authenticator</label>
              <input {...FIELDS.confirmMfaEnrollment.code} id="mfa-setup-code" className={`${inputCls} num text-center text-xl font-bold tracking-[0.2em]`}
                value={code} inputMode="numeric" autoComplete="one-time-code" autoFocus onChange={(e) => setCode(e.target.value)} />
            </div>
            <button type="submit" disabled={confirm.isPending} className="btn-primary disabled:opacity-50">
              {confirm.isPending ? "Checking…" : "Verify and switch MFA on"}
            </button>
          </form>
        </>
      ) : (
        <>
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            {required
              ? "Your company requires MFA for your role. Set it up now — records stay closed on the server until you do."
              : "Add a second lock: after your password, logging in also needs a code from an authenticator app on your phone. Strongly recommended, especially for Admins."}
          </p>
          <form className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end" onSubmit={(e) => {
            e.preventDefault();
            if (!password) { setMsg("Enter your password to start MFA setup."); return; }
            setMsg(""); begin.mutate();
          }}>
            <div>
              <label className={labelCls} htmlFor="mfa-start-password">Confirm your password</label>
              <input {...FIELDS.beginMfaEnrollment.password} id="mfa-start-password" type="password" className={inputCls} value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />
            </div>
            <button type="submit" disabled={begin.isPending} className="btn-primary disabled:opacity-50">
              {begin.isPending ? "Checking…" : "Start MFA setup"}
            </button>
          </form>
        </>
      )}
    </section>
  );
}

const ACCESS_AREAS = ["Operations", "HR & payroll", "Finance", "Business setup", "Industry", "Your entities"];

function SecurityView({ me, company, users, audit, mfaPolicy, mfaRequired }: {
  me: ErpUser; company: string; users: ErpUser[]; audit: State["audit"];
  mfaPolicy: State["mfaPolicy"]; mfaRequired: boolean;
}) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["state"] });
  const [msg, setMsg] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<ErpUser["role"]>("Supervisor");
  const [branch, setBranch] = useState("");
  const [department, setDepartment] = useState("");
  const [allModulesAccess, setAllModulesAccess] = useState(false);
  const [areas, setAreas] = useState<string[]>(["Operations"]);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");

  const create = useMutation({
    mutationFn: () => api.createUser({
      ...auth(), name: name.trim(), email: email.trim(), password, role,
      branch: branch.trim(), department: department.trim(),
      modules: allModulesAccess ? ["*"] : allModules().filter((m) => areas.includes(groupOf(m.id))).map((m) => m.id),
    }),
    onSuccess: (r) => { setMsg(`${r.user.name} can now log in as ${r.user.role}. Give them the temporary password in person; they change it here.`); setName(""); setEmail(""); setPassword(""); },
    onError: (e) => setMsg(e.message),
    onSettled: refresh,
  });
  const changeAccess = useMutation({
    mutationFn: (u: ErpUser & { active: boolean }) => api.updateUserAccess({
      ...auth(), userId: u.id, role: u.role, branch: u.branch, department: u.department,
      modules: u.modules, active: u.active,
    }),
    onSuccess: () => setMsg("Access updated."),
    onError: (e) => setMsg(e.message),
    onSettled: refresh,
  });
  const changePw = useMutation({
    mutationFn: () => api.changePassword({ ...auth(), currentPassword, newPassword }),
    onSuccess: () => { setMsg("Password changed. Your other sessions were signed out."); setCurrentPassword(""); setNewPassword(""); },
    onError: (e) => setMsg(e.message),
  });
  const setPolicy = useMutation({
    mutationFn: (policy: State["mfaPolicy"]) => api.setMfaPolicy({ ...auth(), policy }),
    onSuccess: () => setMsg("MFA policy saved. People who must use MFA set it up at their next screen — records stay closed until they do."),
    onError: (e) => setMsg(e.message),
    onSettled: refresh,
  });

  return (
    <div className="mt-5 space-y-4">
      {msg && <p role="status" className="card px-4 py-3 text-sm font-semibold">{msg}</p>}
      <section className="card p-5 sm:p-6">
        <h2 className="font-display text-lg font-extrabold">Your account</h2>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Company", company], ["Signed in as", `${me.name} · ${me.email}`], ["Role", me.role],
            ["Scope", [me.branch && `Branch ${me.branch}`, me.department, me.modules.includes("*") ? "All modules" : `${me.modules.length} modules`].filter(Boolean).join(" · ") || "Whole company"],
          ].map(([k, v]) => (
            <div key={k} className="rounded-2xl bg-[var(--panel)] p-4">
              <dt className="text-xs font-extrabold uppercase tracking-wide text-[var(--dim)]">{k}</dt>
              <dd className="mt-1 break-words font-bold">{v}</dd>
            </div>
          ))}
        </dl>
        <form className="mt-5 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={(e) => {
          e.preventDefault();
          if (!currentPassword || !newPassword) { setMsg("Enter your current and new password."); return; }
          changePw.mutate();
        }}>
          <div>
            <label className={labelCls} htmlFor="pw-current">Current password</label>
            <input {...FIELDS.changePassword.currentPassword} id="pw-current" type="password" className={inputCls} value={currentPassword} autoComplete="current-password" onChange={(e) => setCurrentPassword(e.target.value)} />
          </div>
          <div>
            <label className={labelCls} htmlFor="pw-new">New password (12+ characters, mixed)</label>
            <input {...FIELDS.changePassword.newPassword} id="pw-new" type="password" className={inputCls} value={newPassword} autoComplete="new-password" onChange={(e) => setNewPassword(e.target.value)} />
          </div>
          <button type="submit" disabled={changePw.isPending} className="btn-primary disabled:opacity-50">Change password</button>
        </form>
      </section>

      <MfaPanel me={me} required={mfaRequired} onChanged={refresh} />

      {me.role === "Admin" && (
        <section className="card p-5 sm:p-6">
          <h2 className="font-display text-lg font-extrabold">Who must use MFA</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            Set up your own MFA first. Required people are not locked out for good: they log in,
            enrol with an authenticator app, and only then can the server show them records.
            {" "}<span className="num font-bold text-[var(--text)]">{users.filter((u) => u.mfaEnabled).length} of {users.length}</span> people have MFA on.
          </p>
          <div className="mt-3 max-w-md">
            <label className={labelCls} htmlFor="mfa-policy">MFA policy for {company}</label>
            <select id="mfa-policy" className={inputCls} value={mfaPolicy} disabled={setPolicy.isPending}
              onChange={(e) => setPolicy.mutate(e.target.value as State["mfaPolicy"])}>
              <option value="optional">Optional for everyone</option>
              <option value="admins">Required for Admins</option>
              <option value="admins-supervisors">Required for Admins and Supervisors</option>
              <option value="everyone">Required for everyone</option>
            </select>
          </div>
        </section>
      )}

      {me.role === "Admin" && (
        <section className="card p-5 sm:p-6">
          <h2 className="font-display text-lg font-extrabold">Add a user to {company}</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            Least privilege by design: pick the role, the areas they work in, and — if they belong to one —
            their branch and department. The server then shows them only records in that scope, in every
            list, total, report and export. A branch user does not see unassigned or other-branch records,
            so set the branch on records they should work with.
          </p>
          <form className="mt-4" onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || !email.trim() || !password) { setMsg("Enter their name, email and a temporary password."); return; }
            if (!allModulesAccess && areas.length === 0) { setMsg("Assign at least one area, or allow all modules."); return; }
            create.mutate();
          }}>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div><label className={labelCls} htmlFor="u-name">Name</label>
                <input {...FIELDS.createUser.name} id="u-name" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></div>
              <div><label className={labelCls} htmlFor="u-email">Email</label>
                <input {...FIELDS.createUser.email} id="u-email" type="email" className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} /></div>
              <div><label className={labelCls} htmlFor="u-password">Temporary password</label>
                <input {...FIELDS.createUser.password} id="u-password" type="password" className={inputCls} value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} /></div>
              <div><label className={labelCls} htmlFor="u-role">Role</label>
                <select id="u-role" className={inputCls} value={role} onChange={(e) => setRole(e.target.value as ErpUser["role"])}>
                  <option>Supervisor</option><option>Viewer</option><option>Admin</option>
                </select></div>
              <div><label className={labelCls} htmlFor="u-branch">Branch (blank = all branches)</label>
                <input {...FIELDS.createUser.branch} id="u-branch" className={inputCls} value={branch} onChange={(e) => setBranch(e.target.value)} /></div>
              <div><label className={labelCls} htmlFor="u-department">Department (blank = all)</label>
                <input {...FIELDS.createUser.department} id="u-department" className={inputCls} value={department} onChange={(e) => setDepartment(e.target.value)} /></div>
            </div>
            <fieldset className="mt-4">
              <legend className="text-sm font-semibold text-[var(--dim)]">Assigned areas</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                <label className="flex min-h-11 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--panel)] px-4 text-sm font-bold">
                  <input type="checkbox" checked={allModulesAccess} onChange={(e) => setAllModulesAccess(e.target.checked)} /> All modules
                </label>
                {ACCESS_AREAS.map((area) => (
                  <label key={area} className="flex min-h-11 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--panel)] px-4 text-sm font-bold">
                    <input type="checkbox" disabled={allModulesAccess} checked={areas.includes(area)}
                      onChange={(e) => setAreas(e.target.checked ? [...areas, area] : areas.filter((x) => x !== area))} />
                    {area}
                  </label>
                ))}
              </div>
            </fieldset>
            <button type="submit" disabled={create.isPending} className="btn-primary mt-4 disabled:opacity-50">
              {create.isPending ? "Creating…" : "Create user"}
            </button>
          </form>

          <h3 className="font-display mt-7 font-extrabold">People in {company} ({users.length})</h3>
          <ul className="mt-3 space-y-2">
            {users.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--panel)] p-4">
                <span aria-hidden="true" className="font-display grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[var(--ink)] font-extrabold text-white">{u.name.trim().slice(0, 1).toUpperCase()}</span>
                <div className="min-w-40 flex-1 leading-tight">
                  <p className="font-bold">{u.name}{u.id === me.id ? " (you)" : ""}{u.active ? "" : " · deactivated"}{" "}
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold text-white ${u.mfaEnabled ? "bg-[var(--teal)]" : "bg-[var(--dim)]"}`}>{u.mfaEnabled ? "MFA on" : "MFA off"}</span>
                  </p>
                  <p className="break-all text-xs text-[var(--dim)]">
                    {u.email} · {[u.branch && `Branch ${u.branch}`, u.department, u.modules.includes("*") ? "all modules" : `${u.modules.length} modules`].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div>
                  <label className="sr-only" htmlFor={`role-${u.id}`}>Role for {u.name}</label>
                  <select id={`role-${u.id}`} className="field px-3 py-2 text-sm font-bold" value={u.role} disabled={u.id === me.id}
                    onChange={(e) => changeAccess.mutate({ ...u, role: e.target.value as ErpUser["role"] })}>
                    <option>Admin</option><option>Supervisor</option><option>Viewer</option>
                  </select>
                </div>
                {u.id !== me.id && (
                  <button type="button" onClick={() => changeAccess.mutate({ ...u, active: !u.active })}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-sm font-bold">
                    {u.active ? `Deactivate ${u.name}` : `Reactivate ${u.name}`}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card p-5 sm:p-6">
          <h2 className="font-display text-lg font-extrabold">Enforced in this ERP</h2>
          <ul className="mt-3 space-y-2.5 text-sm leading-relaxed">
            {[
              "Company isolation on the server: records, layout, attachments, users and audit all belong to one company, and identity comes only from the session — the browser never sends a user or company ID to trust.",
              "Unguessable record IDs, with tenant, module, branch, department and role re-checked on every view, edit, delete, link, import and export. Out-of-scope records answer “not found”, revealing nothing.",
              "Strong password policy, salted PBKDF2 hashing (600,000 rounds), generic login errors, lockout after 5 failures, hashed 12-hour sessions, logout and password change that ends other sessions.",
              "TOTP multi-factor authentication, switched on per person: verified enrolment, single-use codes (a replayed code is refused), hashed one-time recovery codes, the same lockout as passwords, and an Admin policy that can require it by role.",
              "Parameterized database queries only, strict input validation, text rendered as text (no raw HTML), real-image checks on uploads, formula-safe CSV exports, and session tokens in the request body rather than cookies, so cookie CSRF does not apply.",
              "Least-privilege roles, Admin-only users, permissions and period lock, and audit logging of logins, access changes and denied cross-scope attempts.",
            ].map((t) => <li key={t.slice(0, 24)} className="flex gap-2.5"><span aria-hidden="true" className="font-extrabold text-[var(--teal)]">✓</span><span>{t}</span></li>)}
          </ul>
        </section>
        <section className="card p-5 sm:p-6">
          <h2 className="font-display text-lg font-extrabold">A production deployment adds</h2>
          <ul className="mt-3 space-y-2.5 text-sm leading-relaxed text-[var(--dim)]">
            {[
              "A managed identity provider with email verification, password reset and single sign-on. MFA here is real TOTP, but there is no email-based reset: a person who loses both phone and recovery codes needs their Admin and a new account.",
              "A web application firewall, network rate limiting by IP, intrusion monitoring and alerting.",
              "Scheduled encrypted backups, disaster recovery, and a tested restore plan beyond the manual backup export.",
              "Independent third-party penetration testing and dependency scanning in CI (the testing done here is internal, by the builder), plus country-certified payroll and tax packs.",
              "Honest limit: no software can prevent every possible attack. This design closes the common, serious ones — cross-company access, ID guessing, injection, weak passwords and silent privilege changes — and logs what it denies.",
            ].map((t) => <li key={t.slice(0, 24)} className="flex gap-2.5"><span aria-hidden="true" className="font-extrabold">→</span><span>{t}</span></li>)}
          </ul>
        </section>
      </div>

      <section className="card p-5 sm:p-6">
        <h2 className="font-display text-lg font-extrabold">Latest test pass — 16 December 2026</h2>
        <ul className="mt-3 space-y-2.5 text-sm leading-relaxed">
          {[
            "Automated: 50 tests, 828 assertions, 0 failures — MFA enrolment, login challenge, replay and recovery-code reuse refused, lockout, Admin policy gate, tenant isolation by ID, injection, mass assignment, upload abuse, payroll and finance.",
            "Drag and drop: simulated HTML5 drag events with a real dataTransfer payload (a missing payload that would have stopped Firefox drags was fixed), plus the touch/keyboard move buttons checked live. A physical finger drag was not available here.",
            "File picker: real CSV File objects and download Blobs tested — wrong type, empty, oversized and malformed rows refused with the row named; spreadsheet formulas neutralised on export. The audit browser cannot open an OS file dialog.",
            "Tablet: no physical tablet here. Phone and desktop were captured live with no overflow; the 768–1024px layouts were inspected (2-column widgets and forms at 768px, 3-column modules and two-panel login at 1024px, no fixed-width tables).",
            "Load (throwaway in-memory database, one machine — not a production capacity claim): 4 companies, 4,000 imported records in 0.25s, 200 concurrent creates and 200 concurrent reads with zero errors, 100 paginated lists/searches, full-workspace loads of 1,050 records, and 4 concurrent 100-person payrolls. A bounded paginated list, a tenant/date index and a narrower payroll duplicate check were added.",
            "Penetration-test style, internal only — not an independent third-party pen test: auth bypass, session fixation, IDOR, privilege escalation, SQL/LIKE injection, XSS, CSRF shape, brute force, MFA replay, upload and CSV injection, mass assignment, error leakage and audit tampering. Password-change brute force now shares the login lockout.",
            "Dependency scan: the npm audit endpoint returned 403 and OSV timed out in this environment, so all 83 locked packages were inventoried and the main ones checked against public advisories. Findings needing a platform update: zod 4.4.3 (high, GHSA-mrhx-c7xc-m3w5, fixed 4.6.6; pinned by the hosting SDK, and every array here is size-bounded) and ws 8.22.0 (high denial-of-service, fixed 8.23.2; transitive database driver — this app runs no WebSocket server). Drizzle 0.45.2 is the fixed release, and the React Server Components CVEs do not apply to this client-only app.",
          ].map((t) => <li key={t.slice(0, 24)} className="flex gap-2.5"><span aria-hidden="true" className="font-extrabold text-[var(--teal)]">✓</span><span>{t}</span></li>)}
        </ul>
      </section>

      {me.role === "Admin" && (
        <section className="card p-5 sm:p-6">
          <h2 className="font-display text-lg font-extrabold">Recent security activity</h2>
          {audit.filter((a) => a.entity === "security").length === 0
            ? <p className="mt-2 text-sm text-[var(--dim)]">Logins, lockouts, access changes and denied attempts will appear here.</p>
            : (
              <ul className="mt-3 divide-y divide-[var(--border)]">
                {audit.filter((a) => a.entity === "security").slice(0, 20).map((a) => (
                  <li key={a.id} className="flex flex-wrap gap-2 py-2.5 text-sm">
                    <span className="num text-[var(--dim)]">{new Date(a.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
                    <span className="font-bold capitalize">{a.action}</span>
                    <span className="break-all">{a.detail}</span>
                  </li>
                ))}
              </ul>
            )}
        </section>
      )}
    </div>
  );
}

/* Pure logic exposed for the automated tests in tests/. */
export const __test = { payrollLine, parseCsv, csvCell, move, MODULES, TEMPLATES, defaultConfig, parseConfig, dailySummary, round2, dragProps, validateCsvFile, mapCsvImport, recordsCsv };
