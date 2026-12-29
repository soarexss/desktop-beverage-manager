import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FiscalIssue } from "@/components/fiscal-issue";
import { useAuth } from "@/components/auth-context";
import { FileText } from "lucide-react";
import { Panel, StatusBadge, Field } from "@/components/erp";
import { apiGet, apiPost } from "@/lib/api";
import { datePt, money } from "@/lib/format";

export const Route = createFileRoute("/notas")({ component: Notas });

type Invoice = {
  id: string;
  status: "PENDING" | "PROCESSING" | "AUTHORIZED" | "REJECTED" | "CANCELLED";
  number?: string | null;
  accessKey?: string | null;
  rejectionReason?: string | null;
  issuedAt: string;
  order: {
    id: string;
    totalAmount: string | number;
    client: { tradeName: string; document: string };
  };
};

type Order = {
  status: string;
  id: string;
  totalAmount: string | number;
  client: { tradeName: string; document: string };

  items: Array<{
    product: { name: string };
    quantity: string | number;
    totalPrice: string | number;
  }>;
};

function Notas() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const cashier = user.role === "caixa";
  const [orderId, setOrderId] = useState(() =>
    typeof window === "undefined"
      ? ""
      : (new URLSearchParams(window.location.search).get("pedido") ?? ""),
  );

  const invoices = useQuery({
    enabled: !cashier,
    queryKey: ["invoices"],
    queryFn: () => apiGet<Invoice[]>("/invoices"),
  });

  const orders = useQuery({ queryKey: ["orders"], queryFn: () => apiGet<Order[]>("/orders") });
  const selectedOrder = orders.data?.find((order) => order.id === orderId);

  const createInvoice = useMutation({
    mutationFn: () =>
      apiPost<Invoice>("/invoices", { orderId, externalReference: `NFE-${Date.now()}` }),

    onSuccess: () => {
      setOrderId("");
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
    },
  });

  return (
    <div className="grid grid-cols-12 gap-3">
      {!cashier && (
        <Panel
          className="col-span-12 lg:col-span-7"
          title="Pendências internas e documentos de produção"
          bodyClassName="overflow-x-auto p-0"
        >
          <table className="erp-table">
            <thead>
              <tr>
                <th>Número / série</th>
                <th>Pedido</th>
                <th>Destinatario</th>
                <th>Registro</th>
                <th className="text-right">Valor</th>
                <th>Status</th>
                <th>Acoes</th>
              </tr>
            </thead>

            <tbody>
              {(invoices.data ?? []).map((invoice) => (
                <tr key={invoice.id}>
                  <td className="font-mono">
                    {invoice.accessKey
                      ? Number(invoice.accessKey.slice(25, 34)) +
                        " / " +
                        Number(invoice.accessKey.slice(22, 25))
                      : (invoice.number ?? "—")}
                  </td>
                  <td className="font-mono">{invoice.order.id.slice(-6)}</td>
                  <td>{invoice.order.client.tradeName}</td>
                  <td>{datePt(invoice.issuedAt)}</td>

                  <td className="text-right font-semibold tabular-nums">
                    {money(invoice.order.totalAmount)}
                  </td>

                  <td>
                    <StatusBadge
                      kind={
                        invoice.status === "REJECTED"
                          ? "danger"
                          : invoice.status === "AUTHORIZED"
                            ? "success"
                            : "info"
                      }
                    >
                      {
                        {
                          PENDING: "Pendente interna",
                          AUTHORIZED: "Autorizada",
                          PROCESSING: "Processando",
                          REJECTED: "Rejeitada",
                          CANCELLED: "Cancelada",
                        }[invoice.status]
                      }
                    </StatusBadge>
                  </td>

                  <td>
                    <button className="erp-btn" onClick={() => setOrderId(invoice.order.id)}>
                      Selecionar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}

      <Panel className="col-span-12 lg:col-span-5" title="Preparação fiscal">
        <p role="status" className="mb-3 border p-3 text-sm">
          Selecione o pedido e confira a emissão abaixo. Registrar pendência apenas organiza a fila
          interna.
        </p>

        <Field label="Pedido vinculado">
          <select
            className="erp-input"
            aria-label="Pedido vinculado"
            value={orderId}
            onChange={(event) => setOrderId(event.target.value)}
          >
            <option value="">Selecione um pedido</option>

            {(orders.data ?? [])
              .filter((order) => !["CANCELLED", "DRAFT"].includes(order.status))
              .map((order) => (
                <option key={order.id} value={order.id}>
                  {order.id.slice(-6)} - {order.client.tradeName} - {money(order.totalAmount)}
                </option>
              ))}
          </select>
        </Field>
        {selectedOrder && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Destinatario">
                <input className="erp-input" value={selectedOrder.client.tradeName} readOnly />
              </Field>

              <Field label="CNPJ/CPF">
                <input
                  className="erp-input font-mono"
                  value={selectedOrder.client.document}
                  readOnly
                />
              </Field>
            </div>
            <div className="mt-2 erp-label">Itens</div>
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Produto</th>
                  <th>Qtd</th>
                  <th className="text-right">Total</th>
                </tr>
              </thead>

              <tbody>
                {selectedOrder.items.map((item, index) => (
                  <tr key={index}>
                    <td>{item.product.name}</td>
                    <td>{Number(item.quantity)}</td>
                    <td className="text-right tabular-nums">{money(item.totalPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!cashier && !invoices.data?.some((i) => i.order.id === orderId) && (
              <button
                className="erp-btn mt-3"
                onClick={() => createInvoice.mutate()}
                disabled={createInvoice.isPending}
              >
                <FileText />
                Registrar pendência interna
              </button>
            )}
          </>
        )}
        {(orders.error || invoices.error || createInvoice.error) && (
          <p role="alert">{(orders.error || invoices.error || createInvoice.error)?.message}</p>
        )}
      </Panel>
      <FiscalIssue order={selectedOrder} />
    </div>
  );
}
