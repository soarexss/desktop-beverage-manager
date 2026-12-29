import { useAuth } from "@/components/auth-context";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FormEvent, useMemo, useState } from "react";

import {
  Banknote,
  CheckCircle2,
  Download,
  Landmark,
  Plus,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";

import { Panel, StatusBadge, Field } from "@/components/erp";
import { apiGet, apiPatch, apiPost } from "@/lib/api";
import { datePt, dateTimePt, money } from "@/lib/format";

export const Route = createFileRoute("/financeiro")({ component: Financeiro });

type FinancialSummary = {
  totalReceivables: number;
  totalPayables: number;
  pendingBalance: number;
};

type FinancialTransaction = {
  installmentNumber?: number;
  installmentCount?: number;
  orderId?: string;
  overdueDays: number;
  id: string;
  type: "RECEIVABLE" | "PAYABLE";
  status: "PENDING" | "PAID" | "OVERDUE" | "CANCELLED";
  amount: string | number;

  payments?: Array<{ amount: string | number }>;

  description: string;
  dueDate: string;
  client?: { tradeName: string } | null;
};

type CashMovement = {
  id: string;
  type: "SALE" | "RECEIPT" | "PAYMENT" | "WITHDRAWAL" | "SUPPLY" | "TRANSFER" | "ADJUSTMENT";
  amount: string | number;
  methodName?: string | null;
  description: string;
  reference?: string | null;
  createdAt: string;
};

type CashSession = {
  id: string;
  status: "OPEN" | "CLOSED";
  openingBalance: string | number;
  closingBalance?: string | number | null;
  openedAt: string;
  closedAt?: string | null;
  openedBy: { id: string; name: string };
  movements?: CashMovement[];
};

type BankAccount = {
  id: string;
  name: string;
  bankName: string;
  balance: string | number;
};

type Commission = {
  id: string;
  amount: string | number;
  percentage: string | number;
  status: "PENDING" | "PAID" | "CANCELLED";
  seller: { name: string };
  order: { client: { tradeName: string } };
};

const cashMovementLabels: Record<CashMovement["type"], string> = {
  SALE: "Venda",
  RECEIPT: "Recebimento",
  PAYMENT: "Pagamento",
  WITHDRAWAL: "Sangria",
  SUPPLY: "Suprimento",
  TRANSFER: "Transferencia",
  ADJUSTMENT: "Ajuste",
};

function cashSessionBalance(session: CashSession) {
  return (
    Number(session.openingBalance) +
    (session.movements ?? []).reduce((sum, movement) => {
      const value = Number(movement.amount);
      return sum + (movement.type === "WITHDRAWAL" || movement.type === "PAYMENT" ? -value : value);
    }, 0)
  );
}

function Financeiro() {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const [openingBalance, setOpeningBalance] = useState(0);
  const [cashMovementForm, setCashMovementForm] = useState({
    cashSessionId: "",

    type: "SUPPLY" as CashMovement["type"],

    amount: 0,
    methodName: "Dinheiro",
    description: "",
    reference: "",
  });

  const summary = useQuery({
    queryKey: ["financial", "summary"],
    queryFn: () => apiGet<FinancialSummary>("/financial/summary"),
  });

  const transactions = useQuery({
    queryKey: ["financial", "transactions"],
    refetchInterval: 60000,
    queryFn: () => apiGet<FinancialTransaction[]>("/financial/transactions"),
  });

  const cashSessions = useQuery({
    queryKey: ["operations", "cash"],
    queryFn: () => apiGet<CashSession[]>("/operations/cash-sessions"),
  });

  const bankAccounts = useQuery({
    enabled: user.role !== "caixa",
    queryKey: ["operations", "banks"],
    queryFn: () => apiGet<BankAccount[]>("/operations/bank-accounts"),
  });

  const commissions = useQuery({
    enabled: user.role !== "caixa",
    queryKey: ["operations", "commissions"],
    queryFn: () => apiGet<Commission[]>("/operations/commissions"),
  });

  const openCashSessions = useMemo(
    () =>
      (cashSessions.data ?? []).filter(
        (session) =>
          session.status === "OPEN" && (user.role === "admin" || session.openedBy.id === user.id),
      ),
    [cashSessions.data, user.role, user.id],
  );

  const activeCashSession = useMemo(() => {
    const id = cashMovementForm.cashSessionId || openCashSessions[0]?.id;
    return openCashSessions.find((session) => session.id === id);
  }, [cashMovementForm.cashSessionId, openCashSessions]);

  const invalidateOperations = () => {
    queryClient.invalidateQueries({ queryKey: ["operations"] });
    queryClient.invalidateQueries({ queryKey: ["financial"] });
    queryClient.invalidateQueries({ queryKey: ["credit"] });
  };

  const openCash = useMutation({
    mutationFn: () =>
      apiPost<CashSession>("/operations/cash-sessions", {
        openingBalance,
        notes: "Abertura pelo financeiro",
      }),
    onSuccess: () => {
      setOpeningBalance(0);
      invalidateOperations();
    },
  });

  const createCashMovement = useMutation({
    mutationFn: () =>
      apiPost<CashMovement>("/operations/cash-movements", {
        ...cashMovementForm,
        cashSessionId: activeCashSession?.id,
        reference: cashMovementForm.reference || undefined,
      }),
    onSuccess: () => {
      setCashMovementForm({
        cashSessionId: "",
        type: "SUPPLY",
        amount: 0,
        methodName: "Dinheiro",
        description: "",
        reference: "",
      });

      invalidateOperations();
    },
  });

  const closeCash = useMutation({
    mutationFn: (session: CashSession) =>
      apiPatch<CashSession>(`/operations/cash-sessions/${session.id}/close`, {
        closingBalance: cashSessionBalance(session),
        notes: "Fechamento pelo financeiro",
      }),
    onSuccess: () => invalidateOperations(),
  });

  const [paymentForm, setPaymentForm] = useState({
    financialTransactionId: "",
    methodName: "PIX",
    amount: 0,
    externalReference: "",
  });

  const [paymentRequestId, setPaymentRequestId] = useState(() => crypto.randomUUID());

  const [titleForm, setTitleForm] = useState({
    type: "PAYABLE",
    description: "",
    amount: 0,
    dueDate: new Date().toISOString().slice(0, 10),
  });

  const remaining = (row: FinancialTransaction) =>
    row.status === "CANCELLED"
      ? 0
      : Math.round(
          (Number(row.amount) -
            (row.payments ?? []).reduce((sum, p) => sum + Number(p.amount), 0)) *
            100,
        ) / 100;

  const [filter, setFilter] = useState("all");
  const [name, setName] = useState("");
  const receivables = (transactions.data ?? []).filter((row) => row.type === "RECEIVABLE");
  const late = receivables.filter((row) => row.overdueDays > 0);
  const visible = receivables.filter(
    (row) =>
      (filter === "all" ||
        (filter === "late" ? row.overdueDays > 0 : row.installmentNumber && remaining(row) > 0)) &&
      [row.client?.tradeName, row.description]
        .join(" ")
        .toLowerCase()
        .includes(name.trim().toLowerCase()),
  );

  const payment = useMutation({
    mutationFn: () =>
      apiPost("/operations/payments", {
        ...paymentForm,
        requestId: paymentRequestId,
        externalReference: paymentForm.externalReference || undefined,
      }),
    onSuccess: () => {
      setPaymentRequestId(crypto.randomUUID());
      setPaymentForm({
        financialTransactionId: "",
        methodName: "PIX",
        amount: 0,
        externalReference: "",
      });
      invalidateOperations();
    },
  });

  const createTitle = useMutation({
    mutationFn: () => apiPost("/financial/transactions", titleForm),
    onSuccess: () => {
      setTitleForm({ ...titleForm, description: "", amount: 0 });
      invalidateOperations();
    },
  });

  const cards = [
    ["A Receber", money(summary.data?.totalReceivables), "info", TrendingUp],
    ["A Pagar", money(summary.data?.totalPayables), "warning", TrendingDown],
    ["Pendente", money(summary.data?.pendingBalance), "danger", TrendingDown],

    [
      "Bancos",
      money((bankAccounts.data ?? []).reduce((sum, account) => sum + Number(account.balance), 0)),
      "success",
      Landmark,
    ],

    [
      "Caixa aberto",
      money(openCashSessions.reduce((sum, session) => sum + cashSessionBalance(session), 0)),
      "info",
      Wallet,
    ],
  ] as const;
  const iconClasses: Record<string, string> = {
    info: "text-info",
    warning: "text-warning-foreground",
    danger: "text-destructive",
    success: "text-success",
  };

  function submitOpenCash(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    openCash.mutate();
  }

  function submitCashMovement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (
      !activeCashSession ||
      cashMovementForm.amount <= 0 ||
      !cashMovementForm.description.trim()
    ) {
      return;
    }
    createCashMovement.mutate();
  }

  return (
    <div className="grid grid-cols-12 gap-3">
      <Panel
        className="col-span-12 lg:col-span-6"
        title="Registrar recebimento / pagamento conferido"
      >
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            payment.mutate();
          }}
        >
          <p className="text-xs text-muted-foreground">
            Confirme no banco ou terminal antes de registrar. O QR Code não confirma recebimento.
          </p>

          {payment.isError && (
            <p role="alert" className="text-destructive">
              {payment.error.message}
            </p>
          )}
          {payment.isSuccess && <p role="status">Baixa registrada.</p>}
          <Field label="Título em aberto">
            <select
              className="erp-input"
              required
              id="payment-title"
              value={paymentForm.financialTransactionId}
              onChange={(e) => {
                const row = transactions.data?.find((item) => item.id === e.target.value);
                setPaymentForm({
                  ...paymentForm,
                  financialTransactionId: e.target.value,
                  amount: row ? remaining(row) : 0,
                });
              }}
            >
              <option value="">Selecione</option>
              {(transactions.data ?? [])
                .filter((row) => ["PENDING", "OVERDUE"].includes(row.status))
                .map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.type === "PAYABLE" ? "Pagar" : "Receber"}: {row.client?.tradeName}{" "}
                    {row.description} • {datePt(row.dueDate)} - saldo {money(remaining(row))}
                  </option>
                ))}
            </select>
          </Field>

          <div className="grid grid-cols-2 gap-2">
            <Field label="Valor conferido">
              <input
                type="number"
                required
                min="0.01"
                step="0.01"
                className="erp-input"
                value={paymentForm.amount}
                onChange={(e) => setPaymentForm({ ...paymentForm, amount: Number(e.target.value) })}
              />
            </Field>
            <Field label="Forma">
              <select
                className="erp-input"
                value={paymentForm.methodName}
                onChange={(e) => setPaymentForm({ ...paymentForm, methodName: e.target.value })}
              >
                <option>PIX</option>
                <option>DINHEIRO</option>
                <option>CARTAO</option>
                <option>TRANSFERENCIA</option>
              </select>
            </Field>
          </div>

          <Field label="Referência do comprovante">
            <input
              className="erp-input"
              value={paymentForm.externalReference}
              onChange={(e) =>
                setPaymentForm({ ...paymentForm, externalReference: e.target.value })
              }
            />
          </Field>

          <button
            className="erp-btn erp-btn-primary"
            disabled={payment.isPending || !paymentForm.financialTransactionId}
          >
            Confirmar lançamento
          </button>
        </form>
      </Panel>

      <Panel className="col-span-12 lg:col-span-6" title="Novo título avulso">
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            createTitle.mutate();
          }}
        >
          <Field label="Tipo">
            <select
              className="erp-input"
              value={titleForm.type}
              onChange={(e) => setTitleForm({ ...titleForm, type: e.target.value })}
            >
              <option value="PAYABLE">Conta a pagar</option>
              <option value="RECEIVABLE">Conta a receber</option>
            </select>
          </Field>

          <Field label="Descrição">
            <input
              className="erp-input"
              required
              value={titleForm.description}
              onChange={(e) => setTitleForm({ ...titleForm, description: e.target.value })}
            />
          </Field>

          <div className="grid grid-cols-2 gap-2">
            <Field label="Valor">
              <input
                className="erp-input"
                type="number"
                min="0.01"
                step="0.01"
                required
                value={titleForm.amount}
                onChange={(e) => setTitleForm({ ...titleForm, amount: Number(e.target.value) })}
              />
            </Field>
            <Field label="Vencimento">
              <input
                className="erp-input"
                type="date"
                required
                value={titleForm.dueDate}
                onChange={(e) => setTitleForm({ ...titleForm, dueDate: e.target.value })}
              />
            </Field>
          </div>
          <button className="erp-btn erp-btn-primary" disabled={createTitle.isPending}>
            Criar título
          </button>
        </form>
      </Panel>

      <div className="col-span-12 grid grid-cols-2 gap-3 lg:grid-cols-5">
        {cards.map(([label, value, kind, Icon]) => (
          <div key={label} className="erp-panel flex items-center justify-between p-3">
            <div>
              <div className="text-[11px] font-semibold uppercase text-muted-foreground">
                {label}
              </div>

              <div className="mt-1 text-xl font-bold tabular-nums">{value}</div>
            </div>
            <div className="grid h-10 w-10 place-items-center rounded bg-muted">
              <Icon className={`h-5 w-5 ${iconClasses[kind]}`} />
            </div>
          </div>
        ))}
      </div>

      <Panel className="col-span-12 xl:col-span-7" title="Caixa operacional">
        <div className="grid gap-3 lg:grid-cols-7">
          <form className="space-y-2 lg:col-span-2" onSubmit={submitOpenCash}>
            <Field label="Saldo inicial">
              <input
                className="erp-input text-right"
                type="number"
                step={0.01}
                value={openingBalance}
                onChange={(event) => setOpeningBalance(Number(event.target.value))}
              />
            </Field>

            <button
              className="erp-btn erp-btn-primary w-full justify-center"
              disabled={openCash.isPending}
            >
              <Banknote className="h-3.5 w-3.5" />
              Abrir caixa
            </button>
          </form>

          <form className="grid gap-2 lg:col-span-5 lg:grid-cols-5" onSubmit={submitCashMovement}>
            <Field label="Sessao">
              <select
                className="erp-input"
                value={activeCashSession?.id ?? ""}
                onChange={(event) =>
                  setCashMovementForm({ ...cashMovementForm, cashSessionId: event.target.value })
                }
              >
                {openCashSessions.map((session) => (
                  <option key={session.id} value={session.id}>
                    {dateTimePt(session.openedAt)} - {session.openedBy.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Tipo">
              <select
                className="erp-input"
                value={cashMovementForm.type}
                onChange={(event) =>
                  setCashMovementForm({
                    ...cashMovementForm,
                    type: event.target.value as CashMovement["type"],
                  })
                }
              >
                {Object.entries(cashMovementLabels)
                  .filter(([type]) => ["WITHDRAWAL", "SUPPLY", "ADJUSTMENT"].includes(type))
                  .map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Valor">
              <input
                className="erp-input text-right"
                type="number"
                step={0.01}
                value={cashMovementForm.amount}
                onChange={(event) =>
                  setCashMovementForm({ ...cashMovementForm, amount: Number(event.target.value) })
                }
              />
            </Field>
            <Field label="Forma">
              <input
                className="erp-input"
                value={cashMovementForm.methodName}
                onChange={(event) =>
                  setCashMovementForm({ ...cashMovementForm, methodName: event.target.value })
                }
              />
            </Field>
            <Field label="Referencia">
              <input
                className="erp-input"
                value={cashMovementForm.reference}
                onChange={(event) =>
                  setCashMovementForm({ ...cashMovementForm, reference: event.target.value })
                }
              />
            </Field>
            <div className="lg:col-span-4">
              <Field label="Descricao">
                <input
                  className="erp-input"
                  value={cashMovementForm.description}
                  onChange={(event) =>
                    setCashMovementForm({ ...cashMovementForm, description: event.target.value })
                  }
                />
              </Field>
            </div>
            <div className="flex items-end gap-1.5">
              <button
                className="erp-btn flex-1 justify-center"
                disabled={!activeCashSession || createCashMovement.isPending}
              >
                <Plus className="h-3.5 w-3.5" />
                Lancar
              </button>

              <button
                type="button"
                className="erp-btn erp-btn-primary"
                disabled={!activeCashSession || closeCash.isPending}
                onClick={() => activeCashSession && closeCash.mutate(activeCashSession)}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Fechar
              </button>
            </div>
          </form>
        </div>
        <div className="mt-3 max-h-[260px] overflow-auto">
          <table className="erp-table">
            <thead>
              <tr>
                <th>Operador</th>
                <th>Abertura</th>
                <th className="text-right">Saldo atual</th>
                <th>Status</th>
                <th>Ultimo movimento</th>
              </tr>
            </thead>

            <tbody>
              {(cashSessions.data ?? []).slice(0, 8).map((session) => (
                <tr key={session.id}>
                  <td>{session.openedBy.name}</td>
                  <td>{dateTimePt(session.openedAt)}</td>

                  <td className="text-right tabular-nums font-semibold">
                    {money(
                      session.status === "OPEN"
                        ? cashSessionBalance(session)
                        : session.closingBalance,
                    )}
                  </td>

                  <td>
                    <StatusBadge kind={session.status === "OPEN" ? "success" : "muted"}>
                      {session.status}
                    </StatusBadge>
                  </td>

                  <td className="text-muted-foreground">
                    {session.movements?.[0]?.description ?? "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel
        className="col-span-12 xl:col-span-5"
        title="Movimentos recentes do caixa"
        bodyClassName="p-0"
      >
        <table className="erp-table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Tipo</th>
              <th>Descricao</th>
              <th className="text-right">Valor</th>
            </tr>
          </thead>

          <tbody>
            {(cashSessions.data ?? [])
              .flatMap((session) => session.movements ?? [])
              .slice(0, 12)
              .map((movement) => (
                <tr key={movement.id}>
                  <td>{dateTimePt(movement.createdAt)}</td>
                  <td>{cashMovementLabels[movement.type]}</td>
                  <td>{movement.description}</td>

                  <td
                    className={`text-right font-semibold tabular-nums ${movement.type === "WITHDRAWAL" || movement.type === "PAYMENT" ? "text-destructive" : "text-success"}`}
                  >
                    {money(movement.amount)}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </Panel>

      <Panel className="col-span-12 lg:col-span-6" title="Contas a pagar" bodyClassName="p-0">
        <table className="erp-table">
          <thead>
            <tr>
              <th>Descricao</th>
              <th>Vencimento</th>
              <th className="text-right">Valor</th>
              <th>Status</th>
            </tr>
          </thead>

          <tbody>
            {(transactions.data ?? [])
              .filter((row) => row.type === "PAYABLE")
              .map((row) => (
                <tr key={row.id}>
                  <td>{row.description}</td>
                  <td>{datePt(row.dueDate)}</td>
                  <td className="text-right font-semibold tabular-nums">
                    {money(row.amount)}
                    <div className="text-xs text-muted-foreground">
                      Saldo: {money(remaining(row))}
                    </div>
                  </td>

                  <td>
                    <StatusBadge kind={row.status === "PAID" ? "success" : "warning"}>
                      {row.status}
                    </StatusBadge>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </Panel>

      <Panel
        className="col-span-12 lg:col-span-6"
        title="Contas a receber"
        bodyClassName="overflow-x-auto p-0"
      >
        <div className="space-y-2 p-3 text-xs">
          {transactions.isPending ? (
            <p>Carregando títulos…</p>
          ) : transactions.isError ? (
            <p role="alert">Erro ao consultar os títulos.</p>
          ) : (
            <>
              <strong className={late.length ? "text-destructive" : ""}>
                {late.length} parcela(s) vencida(s) •{" "}
                {money(late.reduce((sum, row) => sum + remaining(row), 0))}
              </strong>
              <div className="flex flex-wrap gap-2">
                <select
                  className="erp-input"
                  aria-label="Filtrar recebíveis"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="all">Todos os títulos</option>
                  <option value="terms">Parcelas em aberto</option>
                  <option value="late">Parcelas vencidas</option>
                </select>
                <input
                  className="erp-input"
                  aria-label="Buscar cliente ou pedido"
                  placeholder="Cliente ou pedido"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              {!visible.length && <p>Nenhum título encontrado.</p>}
            </>
          )}
        </div>
        <table className="erp-table">
          <thead>
            <tr>
              <th>Cliente/Descricao</th>
              <th>Vencimento</th>
              <th className="text-right">Valor</th>
              <th>Status</th>
            </tr>
          </thead>

          <tbody>
            {visible.map((row) => (
              <tr key={row.id}>
                <td>
                  {row.client?.tradeName ?? row.description}
                  {row.installmentNumber && (
                    <div className="text-xs">
                      #{row.orderId?.slice(-6)} • {row.installmentNumber}/{row.installmentCount}
                    </div>
                  )}
                </td>
                <td>{datePt(row.dueDate)}</td>
                <td className="text-right font-semibold tabular-nums">
                  {money(row.amount)}
                  <div className="text-xs text-muted-foreground">
                    Saldo: {money(remaining(row))}
                  </div>
                </td>

                <td>
                  <StatusBadge
                    kind={row.status === "PAID" ? "success" : row.overdueDays ? "warning" : "info"}
                  >
                    {row.overdueDays
                      ? row.overdueDays + " dia(s) em atraso"
                      : {
                          PENDING: "Aberto",
                          PAID: "Pago",
                          CANCELLED: "Cancelado",
                          OVERDUE: "Vencido",
                        }[row.status]}
                  </StatusBadge>
                  {remaining(row) > 0 && row.status !== "PAID" && (
                    <button
                      className="erp-btn mt-1"
                      disabled={payment.isPending}
                      onClick={() => {
                        payment.reset();
                        setPaymentForm({
                          financialTransactionId: row.id,
                          amount: remaining(row),
                          methodName: "PIX",
                          externalReference: "",
                        });
                        document.getElementById("payment-title")?.focus();
                      }}
                    >
                      Receber
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      <Panel className="col-span-12 lg:col-span-4" title="Bancos" bodyClassName="p-0">
        <table className="erp-table">
          <thead>
            <tr>
              <th>Conta</th>
              <th className="text-right">Saldo</th>
            </tr>
          </thead>

          <tbody>
            {(bankAccounts.data ?? []).map((account) => (
              <tr key={account.id}>
                <td>
                  <div className="font-semibold">{account.name}</div>
                  <div className="text-[11px] text-muted-foreground">{account.bankName}</div>
                </td>

                <td className="text-right font-semibold tabular-nums">{money(account.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      <Panel className="col-span-12 lg:col-span-8" title="Comissoes" bodyClassName="p-0">
        <table className="erp-table">
          <thead>
            <tr>
              <th>Vendedor</th>
              <th>Cliente</th>
              <th className="text-right">Valor</th>
              <th>Status</th>
            </tr>
          </thead>

          <tbody>
            {(commissions.data ?? []).slice(0, 6).map((commission) => (
              <tr key={commission.id}>
                <td>{commission.seller.name}</td>
                <td>{commission.order.client.tradeName}</td>

                <td className="text-right font-semibold tabular-nums">
                  {money(commission.amount)}
                </td>

                <td>
                  <StatusBadge kind={commission.status === "PAID" ? "success" : "warning"}>
                    {commission.status}
                  </StatusBadge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}
