export function formatCOP(value: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(value);
}

export function formatNumber(value: number, decimals = 2): string {
  return new Intl.NumberFormat('es-CO', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

function toDateLocal(date: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  return new Date(date);
}

export function formatDate(date: string): string {
  return new Intl.DateTimeFormat('es-CO', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(toDateLocal(date));
}

export function formatShortDate(date: string): string {
  return new Intl.DateTimeFormat('es-CO', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(toDateLocal(date));
}

export function formatDateTime(date: string): string {
  return new Intl.DateTimeFormat('es-CO', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(date));
}

export const organizationTypes: Record<string, string> = {
  tienda: 'Tienda',
  supermercado: 'Supermercado',
  residencial: 'Propiedad Horizontal',
  otro: 'Otro',
};

export const roleLabels: Record<string, string> = {
  master: 'Super Administrador',
  admin: 'Administrador',
  user: 'Colaborador',
};

export const orgRoleLabels: Record<string, string> = {
  admin: 'Administrador',
  user: 'Colaborador',
};

export const thirdPartyTypeLabels: Record<string, string> = {
  cliente: 'Cliente',
  proveedor: 'Proveedor',
};

export const documentTypeLabels: Record<string, string> = {
  nit: 'NIT',
  cedula: 'Cédula',
};

export const paymentMethodLabels: Record<string, string> = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia',
  credito: 'Crédito / Fiado',
  cheque: 'Cheque',
};

export const invoiceStatusLabels: Record<string, string> = {
  pagada: 'Pagada',
  credito: 'Crédito',
  anulada: 'Anulada',
};

export const dueTypeLabels: Record<string, string> = {
  ordinaria: 'Ordinaria',
  extraordinaria: 'Extraordinaria',
};

export const dueStatusLabels: Record<string, string> = {
  pendiente: 'Pendiente',
  pagada: 'Pagada',
  parcial: 'Parcial',
  anulada: 'Anulada',
};

export const unitTypeLabels: Record<string, string> = {
  apartamento: 'Apartamento',
  casa: 'Casa',
  local: 'Local',
  oficina: 'Oficina',
  parqueadero: 'Parqueadero',
};

export const accountTypeLabels: Record<string, string> = {
  activo: 'Activo',
  pasivo: 'Pasivo',
  patrimonio: 'Patrimonio',
  ingreso: 'Ingreso',
  gasto: 'Gasto',
  costo: 'Costo (Clase 7 — Costos de Producción)',
  costo_ventas: 'Costo de Ventas (Clase 6 — Costos)',
  orden_deudora: 'Cuentas de Orden Deudoras (Clase 8)',
  orden_acreedora: 'Cuentas de Orden Acreedoras (Clase 9)',
};

export const cashTypeLabels: Record<string, string> = {
  ingreso: 'Ingreso',
  egreso: 'Egreso',
};

export const movementTypeLabels: Record<string, string> = {
  caja_egreso_contrapartida: 'Gasto / Cuenta por Pagar (Débito)',
  caja_egreso: 'Bancos / Caja (Crédito)',
  fondo_imprevistos: 'Fondo de Imprevistos (Reserva)',
  fondo_imprevistos_contrapartida: 'Aporte al Fondo de Imprevistos (Contrapartida)',
  retencion_impuestos: 'Retenciones e Impuestos por Pagar',
  ajustes_cierre: 'Ajustes y Cierre de Periodo',
};

export const movementTypeDescriptions: Record<string, string> = {
  caja_egreso_contrapartida: 'Cuenta de gasto o proveedor (pasivo) que se debita al registrar un egreso o factura de proveedor',
  caja_egreso: 'Cuenta de bancos o caja que se acredita al pagar un egreso',
  fondo_imprevistos: 'Cuenta de reserva donde se constituye el Fondo de Imprevistos',
  fondo_imprevistos_contrapartida: 'Cuenta de bancos o caja que se debita al aportar al Fondo de Imprevistos',
  retencion_impuestos: 'Cuenta de pasivo para retenciones e impuestos deducidos en pagos',
  ajustes_cierre: 'Cuenta utilizada en asientos de ajuste y cierre contable de periodo',
};

export const documentTypeLabelsPH: Record<string, string> = {
  CC: 'Cédula de Ciudadanía',
  NIT: 'NIT',
  CE: 'Cédula de Extranjería',
  Pasaporte: 'Pasaporte',
};

export const revenueFrequencyLabels: Record<string, string> = {
  mensual: 'Mensual',
  bimestral: 'Bimestral',
  trimestral: 'Trimestral',
  anual: 'Anual',
};

export const billingCategoryLabels: Record<string, string> = {
  administracion: 'Administración',
  extraordinaria: 'Extraordinaria',
  penalizacion: 'Penalización',
  reserva: 'Reserva',
  fondo: 'Fondo',
  servicio: 'Servicio',
  otro: 'Otro',
};

export const accountClassLabels: Record<string, string> = {
  real: 'Cuentas Reales (Clases 1-6)',
  orden: 'Cuentas de Orden (Clases 8-9)',
};

export function isCommercial(type: string): boolean {
  return type === 'tienda' || type === 'supermercado';
}

export function isPH(type: string): boolean {
  return type === 'residencial';
}

export const accountingDocLabels: Record<string, string> = {
  CE: 'Comprobante de Egreso',
  RC: 'Recibo de Caja',
  FV: 'Factura de Venta',
  FC: 'Factura de Compra',
  NC: 'Nota Crédito',
  ND: 'Nota Débito',
  NT: 'Comprobante Contable / Nota de Contabilidad',
  CC: 'Cuenta de Cobro',
};

export const defaultAccountingDocs: { prefix: string; label: string }[] = [
  { prefix: 'CE', label: 'Comprobante de Egreso' },
  { prefix: 'RC', label: 'Recibo de Caja' },
  { prefix: 'FV', label: 'Factura de Venta' },
  { prefix: 'FC', label: 'Factura de Compra' },
  { prefix: 'NC', label: 'Nota Crédito' },
  { prefix: 'ND', label: 'Nota Débito' },
  { prefix: 'NT', label: 'Comprobante Contable / Nota de Contabilidad' },
  { prefix: 'CC', label: 'Cuenta de Cobro' },
];
