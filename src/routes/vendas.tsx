import { useAuth } from "@/components/auth-context";
import { CardPaymentPanel } from "@/components/card-payment-panel";

import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useEffect, useRef, useState } from "react";

import { useCredit, afterDays, installmentCents } from "@/lib/credit";
import {
  CalendarDays,
  Banknote,
  CreditCard,
  Minus,
  Plus,
  QrCode,
  Receipt,
  Search,
  Trash2,
} from "lucide-react";
import { Panel, Field, StatusBadge } from "@/components/erp";

import { apiGet, apiPatch, apiPost } from "@/lib/api";

import { packLabels, packCodes, type PackCode, type Packages } from "@/lib/packaging";
import { money } from "@/lib/format";

export const Route = createFileRoute("/vendas")({ component: Vendas });

type Product = {
  id: string;
  sku: string;

  barcode?: string | null;

  isActive?: boolean;

  name: string;
  price: string | number;
  wholesalePrice?: string | null;
  packages?: Packages;
};

type Client = {
  id: string;
  tradeName: string;
};

type Order = {
  reversal?: { refundAmount: string; refundTitleId?: string } | null;
  financialTransactions?: { installmentNumber: number; dueDate: string; amount: string }[];
  id: string;
  totalAmount: string | number;
  status: string;
  client?: { tradeName: string };
};

type PixCode = {
  qrCode: string;
  copyPaste: string;
  message: string;
  amount: string;
  merchantName: string;
  txid: string;
};

type CartItem = Product & {
  qty: number;
  key: string;
  packaging: PackCode;
  priceTier: "RETAIL" | "WHOLESALE";
};

function Vendas() {
  const queryClient = useQueryClient();

  const { user } = useAuth();

  const [search, setSearch] = useState("");

  const searchRef = useRef<HTMLInputElement>(null);

  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const [pix, setPix] = useState<PixCode | null>(null);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [discount, setDiscount] = useState(0);
  const [clientId, setClientId] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("PIX");
  const [wholesale, setWholesale] = useState(false);
  const [returnOrder, setReturnOrder] = useState<{ id: string; requestId: string }>();
  const [lastOrder, setLastOrder] = useState<Order | null>(null);

  const products = useQuery({
    queryKey: ["products"],
    queryFn: () => apiGet<Product[]>("/products"),
  });

  const clients = useQuery({ queryKey: ["clients"], queryFn: () => apiGet<Client[]>("/clients") });
  const orders = useQuery({ queryKey: ["orders"], queryFn: () => apiGet<Order[]>("/orders") });

  const subtotal = cart.reduce((sum, item) => sum + Number(item.price) * item.qty, 0);
  const discountAmount = Math.round((Math.round(subtotal * 100) * discount) / 100) / 100;
  const cents = Math.round((subtotal - discountAmount) * 100);
  const total = cents / 100;
  const deferred = paymentMethod === "PRAZO";
  const credit = useCredit(deferred ? clientId : undefined);
  const [count, setCount] = useState(1);
  const [dates, setDates] = useState<string[]>([]);
  const today = credit.data?.today;
  const dueDates = Array.from(
    { length: count },
    (_, i) => dates[i] ?? (today ? afterDays(today, (i + 1) * 30) : ""),
  );
  const blockReason = !deferred
    ? ""
    : !clientId
      ? "Selecione o cliente para consultar o crédito."
      : credit.isError
        ? "Crédito indisponível. Atualize a consulta."
        : !credit.data
          ? "Consultando crédito…"
          : Number(credit.data.overdue) > 0
            ? "Parcelas vencidas de " + money(credit.data.overdue) + ". Regularize no financeiro."
            : Number(credit.data.available) < total
              ? "Limite insuficiente para esta venda."
              : cents < count
                ? "Cada parcela precisa ter ao menos um centavo."
                : dueDates.some((day, i) => !day || day <= (dueDates[i - 1] ?? credit.data.today))
                  ? "Escolha datas futuras em ordem crescente."
                  : "";
  const lastTerms = lastOrder?.financialTransactions ?? [];

  const createOrder = useMutation({
    mutationFn: () =>
      apiPost<Order>("/orders", {
        requestId,

        paymentMethod,
        dueDates: deferred ? dueDates : undefined,

        clientId,
        discountAmount,
        items: cart.map((item) => ({
          productId: item.id,
          quantity: item.qty,
          packaging: item.packaging,
          priceTier: item.priceTier,
        })),
        notes: `Pagamento: ${paymentMethod}`,
      }),
    onSuccess: (order) => {
      setRequestId(crypto.randomUUID());

      setLastOrder(order);
      setDates([]);
      setCount(1);

      setPix(null);

      if (paymentMethod === "PIX") pixRequest.mutate(order.id);

      setCart([]);
      setDiscount(0);
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      queryClient.invalidateQueries({ queryKey: ["inventory-movements"] });

      queryClient.invalidateQueries();
    },
  });

  const reverse = useMutation({
    mutationFn: ({ id, requestId, reason }: { id: string; requestId: string; reason: string }) =>
      apiPost<Order>(`/orders/${id}/reversal`, { requestId, reason }),
    onSuccess: (order) => {
      setLastOrder(order);
      setReturnOrder(undefined);
      setPix(null);
      void queryClient.invalidateQueries();
    },
  });

  const add = (product: Product, packaging: PackCode = "UN") => {
    const pack = packaging === "UN" ? null : product.packages?.[packaging];
    const price = wholesale
      ? pack
        ? pack.wholesale
        : product.wholesalePrice
      : pack
        ? pack.retail
        : product.price;
    if (price == null) return;
    const priceTier = wholesale ? "WHOLESALE" : "RETAIL";
    const key = [product.id, packaging, priceTier].join(":");
    setLastOrder(null);
    setPix(null);
    setCart((current) => {
      const found = current.find((item) => item.key === key);
      return found
        ? current.map((item) => (item.key === key ? { ...item, qty: item.qty + 1 } : item))
        : [...current, { ...product, qty: 1, key, packaging, priceTier, price }];
    });
  };

  const inc = (id: string, delta: number) =>
    setCart((current) =>
      current.map((item) =>
        item.key === id ? { ...item, qty: Math.max(1, item.qty + delta) } : item,
      ),
    );

  const rm = (id: string) => setCart((current) => current.filter((item) => item.key !== id));

  function finish() {
    if (
      blockReason ||
      createOrder.isPending ||
      !clientId ||
      !cart.length ||
      discount < 0 ||
      discount > 100
    ) {
      return;
    }
    createOrder.mutate();
  }

  const pixRequest = useMutation({
    mutationFn: (id: string) => apiGet<PixCode>(`/orders/${id}/pix`),
    onSuccess: setPix,
  });

  const cancelOrder = useMutation({
    mutationFn: (id: string) => apiPatch(`/orders/${id}/status`, { status: "CANCELLED" }),
    onSuccess: () => {
      setLastOrder(null);
      setPix(null);
      void queryClient.invalidateQueries();
    },
  });

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "F2") {
        event.preventDefault();
        searchRef.current?.focus();
      }

      if (event.key === "F10") {
        event.preventDefault();
        finish();
      }

      if (event.key === "Escape" && !createOrder.isPending) {
        setCart([]);
        setRequestId(crypto.randomUUID());
      }
    };

    window.addEventListener("keydown", handler);

    return () => window.removeEventListener("keydown", handler);
  });

  const visibleProducts = (products.data ?? []).filter(
    (p) =>
      p.isActive !== false &&
      [p.name, p.sku, p.barcode].some((v) => v?.toLowerCase().includes(search.toLowerCase())),
  );

  return (
    <div className="grid grid-cols-12 gap-3" style={{ minHeight: "calc(100vh - 220px)" }}>
      <Panel
        className="col-span-12 lg:col-span-8 flex flex-col"
        title="PDV - Frente de Caixa"
        actions={
          <span className="text-[11px] text-muted-foreground">
            {orders.data?.length ?? 0} pedidos no banco
          </span>
        }
      >
        <div className="relative mb-3">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />

          <input
            ref={searchRef}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                const match = products.data?.find((p) => p.barcode === search || p.sku === search);
                if (match?.isActive !== false && match) {
                  add(match);
                  setSearch("");
                }
              }
            }}
            aria-label="Buscar produto ou código de barras"
            className="erp-input py-2 pl-8 text-base"
            placeholder="Bipar codigo de barras ou buscar produto... (F2)"
          />
        </div>
        <label className="flex gap-2 p-2 text-sm">
          <input
            type="checkbox"
            checked={wholesale}
            onChange={(event) => setWholesale(event.target.checked)}
          />{" "}
          Usar preços de atacado
        </label>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {visibleProducts.map((product) => (
            <div key={product.id} className="erp-panel">
              <button
                disabled={wholesale && product.wholesalePrice == null}
                onClick={() => add(product)}
                className="erp-panel flex flex-col items-start gap-1 p-2.5 text-left transition hover:border-accent hover:shadow-md"
              >
                <div className="grid h-12 w-full place-items-center rounded bg-muted text-lg font-bold text-accent">
                  BEV
                </div>

                <div className="text-[12px] font-semibold leading-tight">{product.name}</div>

                <div className="text-[13px] font-bold text-accent tabular-nums">
                  {wholesale && product.wholesalePrice == null
                    ? "Sem preço de atacado"
                    : money(wholesale ? product.wholesalePrice : product.price)}
                </div>
              </button>
              <div className="flex flex-wrap gap-1 p-1">
                {packCodes.map((code) => {
                  const pack = product.packages?.[code];
                  const price = wholesale ? pack?.wholesale : pack?.retail;
                  return (
                    pack && (
                      <button
                        className="erp-btn text-xs"
                        key={code}
                        disabled={price == null}
                        onClick={() => add(product, code)}
                      >
                        {packLabels[code]} ({pack.units}) ·{" "}
                        {price == null ? "Sem preço" : money(price)}
                      </button>
                    )
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </Panel>

      <div className="col-span-12 flex flex-col gap-3 lg:col-span-4">
        <Panel
          title={
            <span className="flex items-center gap-2">
              <Receipt className="h-3.5 w-3.5" /> Carrinho
            </span>
          }
          actions={<span className="text-[11px] text-muted-foreground">{cart.length} itens</span>}
          bodyClassName="p-0"
        >
          <div className="max-h-72 overflow-auto">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Produto</th>
                  <th className="text-center">Qtd</th>
                  <th className="text-right">Total</th>
                  <th></th>
                </tr>
              </thead>

              <tbody>
                {cart.map((item) => (
                  <tr key={item.key}>
                    <td>
                      <div className="text-[12px] font-semibold">{item.name}</div>

                      <div className="text-[11px] text-muted-foreground tabular-nums">
                        {money(item.price)} · {packLabels[item.packaging]} ·{" "}
                        {item.priceTier === "WHOLESALE" ? "Atacado" : "Varejo"}
                      </div>
                    </td>
                    <td>
                      <div className="flex items-center justify-center gap-1">
                        <button
                          aria-label={`Diminuir ${item.name}`}
                          onClick={() => inc(item.key, -1)}
                          className="erp-btn px-1 py-0.5"
                        >
                          <Minus className="h-3 w-3" />
                        </button>

                        <span className="w-7 text-center font-semibold tabular-nums">
                          {item.qty}
                        </span>

                        <button
                          aria-label={`Aumentar ${item.name}`}
                          onClick={() => inc(item.key, 1)}
                          className="erp-btn px-1 py-0.5"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    </td>

                    <td className="text-right font-bold tabular-nums">
                      {money(Number(item.price) * item.qty)}
                    </td>
                    <td>
                      <button
                        aria-label={`Remover ${item.name}`}
                        onClick={() => rm(item.key)}
                        className="text-destructive hover:text-destructive/70"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel title="Totalizacao" className="flex-1">
          {lastOrder && (
            <div className="mb-2 rounded border border-success/30 bg-success/10 p-2 text-[12.5px]">
              Pedido {lastOrder.id.slice(-6)} gravado com status{" "}
              <StatusBadge kind="success">{lastOrder.status}</StatusBadge>
            </div>
          )}
          <div className="space-y-1.5 text-[13px]">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Subtotal</span>
              <span className="tabular-nums">{money(subtotal)}</span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Desconto %</span>

              <input
                type="number"
                min="0"
                max="100"
                value={discount}
                onChange={(event) => setDiscount(Number(event.target.value))}
                className="erp-input w-20 py-0.5 text-right"
              />
            </div>

            <div className="flex justify-between text-destructive">
              <span>Desconto R$</span>
              <span className="tabular-nums">- {money(discountAmount)}</span>
            </div>

            <div className="my-2 border-t" />
            <div className="flex items-baseline justify-between">
              <span className="text-[12px] font-semibold uppercase">Total a pagar</span>
              <span className="text-2xl font-bold tabular-nums text-accent">{money(total)}</span>
            </div>
          </div>

          <div className="mt-3 border-t pt-2">
            <div className="erp-label">Forma de pagamento</div>
            <div className="grid grid-cols-4 gap-1.5">
              <button
                className={`erp-btn flex-col py-2 ${paymentMethod === "DINHEIRO" ? "border-accent" : ""}`}
                onClick={() => setPaymentMethod("DINHEIRO")}
              >
                <Banknote className="h-4 w-4" />
                <span className="text-[11px]">Dinheiro</span>
              </button>

              <button
                className={`erp-btn flex-col py-2 ${paymentMethod === "PIX" ? "border-accent" : ""}`}
                onClick={() => setPaymentMethod("PIX")}
              >
                <QrCode className="h-4 w-4" />
                <span className="text-[11px]">PIX</span>
              </button>

              <button
                className={`erp-btn flex-col py-2 ${paymentMethod === "CARTAO" ? "border-accent" : ""}`}
                onClick={() => setPaymentMethod("CARTAO")}
              >
                <CreditCard className="h-4 w-4" />
                <span className="text-[11px]">Cartão</span>
              </button>
              <button
                className={`erp-btn flex-col py-2 ${deferred ? "border-accent" : ""}`}
                aria-pressed={deferred}
                onClick={() => setPaymentMethod("PRAZO")}
              >
                <CalendarDays className="h-4 w-4" />
                <span className="text-[11px]">A prazo</span>
              </button>
            </div>
          </div>

          <p className="mt-2 text-xs text-muted-foreground">
            Dinheiro baixa no caixa aberto. PIX exige conferência. Cartão pode usar uma maquininha
            integrada ou registro manual do comprovante.
          </p>

          {lastTerms.length > 0 && (
            <details className="mt-2 text-xs">
              <summary>
                Pedido {lastOrder?.id.slice(-6)} • {lastTerms.length} parcela(s) no financeiro
              </summary>
              {lastTerms.map((part) => (
                <p key={part.installmentNumber}>
                  {part.installmentNumber}ª •{" "}
                  {part.dueDate.slice(0, 10).split("-").reverse().join("/")} • {money(part.amount)}
                </p>
              ))}
            </details>
          )}
          {lastOrder &&
            ["admin", "financeiro"].includes(user.role) &&
            ["CONFIRMED", "COMPLETED"].includes(lastOrder.status) &&
            !lastOrder.reversal &&
            (returnOrder?.id === lastOrder.id ? (
              <form
                className="mt-2 space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  reverse.mutate({
                    ...returnOrder,
                    reason: String(new FormData(event.currentTarget).get("reason")),
                  });
                }}
              >
                <p className="text-xs">
                  Confirme que toda a mercadoria voltou ao estoque. O valor recebido será lançado em
                  Contas a pagar.
                </p>
                <label>
                  Motivo
                  <input
                    className="erp-input"
                    name="reason"
                    minLength={5}
                    maxLength={500}
                    required
                  />
                </label>
                <button className="erp-btn" disabled={reverse.isPending}>
                  Confirmar devolução integral
                </button>
                <button
                  type="button"
                  className="erp-btn"
                  disabled={reverse.isPending}
                  onClick={() => setReturnOrder(undefined)}
                >
                  Voltar
                </button>
                {reverse.isError && <p role="alert">{reverse.error.message}</p>}
              </form>
            ) : (
              <button
                className="erp-btn mt-2"
                onClick={() => {
                  reverse.reset();
                  setReturnOrder({ id: lastOrder.id, requestId: crypto.randomUUID() });
                }}
              >
                Devolver venda
              </button>
            ))}
          {lastOrder?.reversal && (
            <p role="status" className="mt-2">
              Venda devolvida.{" "}
              {lastOrder.reversal.refundTitleId &&
                "Estorno gerado em Contas a pagar de " +
                  money(lastOrder.reversal.refundAmount) +
                  "."}
            </p>
          )}
          {lastOrder && !lastTerms.length && lastOrder.status !== "CANCELLED" && (
            <CardPaymentPanel key={lastOrder.id} orderId={lastOrder.id} />
          )}

          {pix && lastOrder && pix.txid === lastOrder.id && (
            <div className="mt-3 border p-3">
              <p className="font-semibold">PIX do pedido: {money(pix.amount)}</p>
              <p className="text-xs">Recebedor configurado: {pix.merchantName}</p>
              <img src={pix.qrCode} alt="QR Code PIX da venda" className="mx-auto w-64 bg-white" />
              <p className="text-xs">{pix.message}</p>
              <Field label="PIX copia e cola">
                <textarea readOnly className="erp-input" value={pix.copyPaste} />
              </Field>
              <button
                className="erp-btn"
                onClick={() => void navigator.clipboard.writeText(pix.copyPaste)}
              >
                Copiar PIX
              </button>
            </div>
          )}

          {lastOrder && (
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                className="erp-btn"
                disabled={
                  lastTerms.length > 0 || pixRequest.isPending || lastOrder.status === "CANCELLED"
                }
                onClick={() => pixRequest.mutate(lastOrder.id)}
              >
                Gerar PIX do pedido
              </button>
              {["admin", "fiscal", "caixa"].includes(user.role) &&
                lastOrder.status !== "CANCELLED" && (
                  <a className="erp-btn" href={"/notas?pedido=" + encodeURIComponent(lastOrder.id)}>
                    Emitir nota fiscal
                  </a>
                )}
              <button
                className="erp-btn"
                disabled={
                  cancelOrder.isPending || ["CANCELLED", "COMPLETED"].includes(lastOrder.status)
                }
                onClick={() => {
                  if (window.confirm("Cancelar pedido não pago e devolver itens ao estoque?"))
                    cancelOrder.mutate(lastOrder.id);
                }}
              >
                Cancelar pedido gravado
              </button>
            </div>
          )}

          <div className="mt-3 grid grid-cols-2 gap-2">
            <Field label="Cliente">
              <select
                className="erp-input"
                value={clientId}
                aria-label="Cliente"
                onChange={(event) => {
                  setClientId(event.target.value);
                  setDates([]);
                  setCount(1);
                }}
              >
                <option value="">Selecione</option>

                {(clients.data ?? []).map((client) => (
                  <option key={client.id} value={client.id}>
                    {client.tradeName}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Vendedor">
              <input className="erp-input" value={user.name} readOnly />
            </Field>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            {deferred && (
              <section className="col-span-2 space-y-2 text-xs" aria-label="Venda a prazo">
                {credit.data && (
                  <>
                    <p>
                      Disponível <strong>{money(credit.data.available)}</strong> de{" "}
                      {money(credit.data.limit)} • Em aberto {money(credit.data.used)}
                    </p>
                    <Field label="Parcelas sem juros">
                      <select
                        aria-label="Parcelas sem juros"
                        className="erp-input"
                        value={count}
                        onChange={(e) => setCount(Number(e.target.value))}
                      >
                        {Array.from({ length: 24 }, (_, i) => (
                          <option key={i} value={i + 1}>
                            {i + 1}x
                          </option>
                        ))}
                      </select>
                    </Field>
                    <div className="max-h-44 space-y-1 overflow-auto">
                      {dueDates.map((day, i) => (
                        <label key={i} className="flex items-center justify-between gap-1">
                          <span>
                            {i + 1}ª • {money(installmentCents(Math.max(0, cents), count, i) / 100)}
                          </span>
                          <input
                            className="erp-input max-w-40"
                            type="date"
                            aria-label={"Vencimento " + (i + 1)}
                            min={afterDays(credit.data!.today, 1)}
                            value={day}
                            onChange={(e) => {
                              const next = [...dueDates];
                              next[i] = e.target.value;
                              setDates(next);
                            }}
                          />
                        </label>
                      ))}
                    </div>
                  </>
                )}
                {blockReason && (
                  <p role="status" className="text-destructive">
                    {blockReason}
                  </p>
                )}
                {credit.isError && (
                  <button className="erp-btn" onClick={() => credit.refetch()}>
                    Atualizar crédito
                  </button>
                )}
              </section>
            )}
            {createOrder.isError && (
              <p className="col-span-2 text-destructive" role="alert">
                {createOrder.error.message}
              </p>
            )}
            <button
              className="erp-btn"
              onClick={() => {
                setCart([]);
                setRequestId(crypto.randomUUID());
              }}
            >
              Cancelar (Esc)
            </button>

            <button
              className="erp-btn erp-btn-primary py-2 text-base font-bold"
              onClick={finish}
              disabled={
                Boolean(blockReason) ||
                !cart.length ||
                !clientId ||
                createOrder.isPending ||
                discount < 0 ||
                discount > 100
              }
            >
              {createOrder.isPending ? "Gravando..." : "Finalizar (F10)"}
            </button>
          </div>
        </Panel>
      </div>
      <Panel
        className="col-span-12"
        title="Pedidos recentes — selecione para cobrar ou cancelar"
        bodyClassName="p-0"
      >
        <table className="erp-table">
          <thead>
            <tr>
              <th>Pedido</th>
              <th>Cliente</th>
              <th>Status</th>
              <th>Valor</th>
              <th>Ação</th>
            </tr>
          </thead>
          <tbody>
            {(orders.data ?? []).slice(0, 20).map((order) => (
              <tr key={order.id}>
                <td className="font-mono">{order.id.slice(-6)}</td>
                <td>{order.client?.tradeName ?? "—"}</td>
                <td>{order.status}</td>
                <td>{money(order.totalAmount)}</td>
                <td>
                  <button
                    className="erp-btn"
                    disabled={cart.length > 0}
                    title={
                      cart.length
                        ? "Finalize ou limpe o carrinho antes de selecionar outro pedido"
                        : undefined
                    }
                    aria-label={`Selecionar pedido ${order.id.slice(-6)}`}
                    onClick={() => {
                      setLastOrder(order);
                      setPix(null);
                    }}
                  >
                    Selecionar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!orders.isPending && !orders.isError && !orders.data?.length && (
          <p className="p-3 text-sm">Nenhum pedido cadastrado.</p>
        )}
      </Panel>
    </div>
  );
}
