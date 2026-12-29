import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost } from "@/lib/api";
import { Field, Panel } from "@/components/erp";
import { useAuth } from "@/components/auth-context";
import { money, datePt } from "@/lib/format";

const base = "/fiscal-transmissions";
type DocumentRow = {
  id: string;
  orderId: string;
  environment: string;
  model: string;
  status: string;
  message?: string;
  accessKey?: string;
  protocol?: string;
  danfe: boolean;
  updatedAt: string;
};
type Setup = {
  issuer: string;
  state: string;
  test: boolean;
  production: boolean;
  approved: string[];
  documents: DocumentRow[];
};
type Draft = {
  items: {
    name: string;
    suggested: boolean;
    codigo_produto: string;
    codigo_ncm: string;
    cfop: string;
    unidade_comercial: string;
  }[];
  methods: { method: string; amount: string }[];
};
type Order = {
  id: string;
  totalAmount: string | number;
  client: { document: string; tradeName: string };
};
const states: Record<string, string> = {
  AUTHORIZED: "Autorizada",
  REJECTED: "Rejeitada",
  UNKNOWN: "Consultar situação",
  PROCESSING: "Processando",
  CANCELLED: "Cancelada",
  DENIED: "Denegada",
  NOT_FOUND: "Não localizada",
};
const label = (m: string) => (m === "nfe" ? "NF-e" : "NFC-e");
const taxFields = {
  unidade_comercial: "Unidade",
  codigo_ncm: "NCM",
  cfop: "CFOP",
  cest: "CEST",
  icms_origem: "Origem ICMS",
  icms_situacao_tributaria: "CST / CSOSN",
  pis_situacao_tributaria: "CST PIS",
  cofins_situacao_tributaria: "CST COFINS",
};
const address = {
  logradouro_destinatario: "Logradouro",
  numero_destinatario: "Número",
  bairro_destinatario: "Bairro",
  municipio_destinatario: "Município",
  uf_destinatario: "UF",
  cep_destinatario: "CEP (8 dígitos)",
  inscricao_estadual_destinatario: "Inscrição estadual",
};
const methods: Record<string, Record<string, string>> = {
  PIX: { "20": "Pix estático", "17": "Pix dinâmico" },
  CARTAO: { "03": "Crédito", "04": "Débito" },
  DINHEIRO: { "01": "Dinheiro" },
  PRAZO: { "14": "Duplicata", "15": "Boleto", "18": "Transferência", "21": "Crédito da loja" },
};

function Choice({
  name,
  title,
  options,
}: {
  name: string;
  title: string;
  options: Record<string, string>;
}) {
  return (
    <Field label={title}>
      <select aria-label={title} className="erp-input" name={name} required defaultValue="">
        <option value="">Selecione</option>
        {Object.entries(options).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </Field>
  );
}
function Inputs({
  names,
  prefix = "",
  defaults = {},
}: {
  names: Record<string, string>;
  prefix?: string;
  defaults?: Record<string, string | boolean>;
}) {
  return (
    <>
      {Object.entries(names).map(([key, title]) => (
        <Field key={key} label={title}>
          <input
            aria-label={title}
            className="erp-input"
            name={prefix + key}
            defaultValue={String(defaults[key] ?? "")}
            required={!["cest", "inscricao_estadual_destinatario"].includes(key)}
          />
        </Field>
      ))}
    </>
  );
}
function Extra({ name }: { name: string }) {
  const [rows, setRows] = useState<number[]>([]);
  const fields = name.startsWith("i")
    ? [
        "icms_base_calculo",
        "icms_aliquota",
        "icms_valor",
        "icms_modalidade_base_calculo",
        "pis_base_calculo",
        "pis_aliquota_porcentual",
        "pis_valor",
        "cofins_base_calculo",
        "cofins_aliquota_porcentual",
        "cofins_valor",
        "codigo_beneficio_fiscal",
        "codigo_barras",
        "codigo_barras_tributavel",
      ]
    : name.startsWith("h")
      ? [
          "informacoes_adicionais_contribuinte",
          "complemento_destinatario",
          "nome_transportador",
          "cnpj_transportador",
          "placa_veiculo",
          "uf_veiculo",
          "valor_icms",
          "valor_pis",
          "valor_cofins",
        ]
      : ["cnpj_credenciadora", "bandeira_operadora", "numero_autorizacao"];
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-xs">Campos complementares da Focus</summary>
      <datalist id={name}>
        {fields.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      {rows.map((row) => (
        <div key={row} className="flex gap-1 my-1">
          <input
            aria-label="Campo da Focus"
            className="erp-input min-w-0"
            name={name + "Key"}
            list={name}
            required
            pattern="[a-z][a-z0-9_]+"
            placeholder="Campo fiscal"
          />
          <input
            aria-label="Valor complementar"
            className="erp-input min-w-0"
            name={name + "Value"}
            required
            placeholder="Valor"
          />
          <button
            type="button"
            className="erp-btn"
            onClick={() => setRows(rows.filter((r) => r !== row))}
          >
            Remover
          </button>
        </div>
      ))}
      <button
        className="erp-btn mt-1"
        type="button"
        onClick={() => setRows([...rows, (rows[rows.length - 1] ?? 0) + 1])}
      >
        Adicionar campo
      </button>
    </details>
  );
}
function values(form: FormData, prefix: string) {
  const extra = form.getAll(prefix + "extraValue");
  const result: Record<string, string> = {};
  for (const [k, v] of form)
    if (k.startsWith(prefix) && !k.startsWith(prefix + "extra"))
      result[k.slice(prefix.length)] = String(v);
  form.getAll(prefix + "extraKey").forEach((k, i) => {
    const key = String(k);
    if (key in result) throw Error();
    result[key] = String(extra[i]);
  });
  return result;
}
function Issue({
  order,
  model,
  env,
  enabled,
}: {
  order: Order;
  model: string;
  env: string;
  enabled: boolean;
}) {
  const client = useQueryClient();
  const [error, setError] = useState("");
  const draft = useQuery({
    queryKey: ["fiscal-draft", order.id, model],
    queryFn: () => apiGet<Draft>(base + "/draft/" + order.id + "/" + model),
    refetchOnWindowFocus: false,
  });
  const submit = useMutation({
    mutationFn: (fields: object) =>
      apiPost(base, { orderId: order.id, model, environment: env, fields, confirmed: true }),
    onSettled: () => client.invalidateQueries(),
  });
  if (draft.isPending) return <p role="status">Conferindo pagamentos e itens…</p>;
  if (draft.isError) return <p role="alert">{draft.error.message}</p>;
  const { items, methods: payments } = draft.data;
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        setError("");
        try {
          const form = new FormData(event.currentTarget);
          const fields = {
            ...values(form, "h."),
            items: items.map((it, i) => ({
              ...values(form, "i" + i + "."),
              codigo_produto: it.codigo_produto,
            })),
            formas_pagamento: payments.map((_, i) => values(form, "p" + i + ".")),
          };
          if (
            window.confirm(
              (env === "production" ? "Emitir documento fiscal REAL" : "Emitir em homologação") +
                " · " +
                label(model) +
                " · " +
                money(order.totalAmount) +
                "?",
            )
          )
            submit.mutate(fields);
        } catch {
          setError("Confira se há campos complementares repetidos.");
        }
      }}
    >
      <p className="font-semibold">
        {order.client.tradeName} · {money(order.totalAmount)}
      </p>
      <Field label="Natureza da operação">
        <input
          className="erp-input"
          aria-label="Natureza da operação"
          required
          name="h.natureza_operacao"
          defaultValue="Venda de mercadoria"
        />
      </Field>
      {model === "nfe" ? (
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend>Destinatário · {order.client.document}</legend>
          <Inputs names={address} prefix="h." />
          <Choice
            name="h.indicador_inscricao_estadual_destinatario"
            title="Contribuinte ICMS"
            options={{ 1: "Contribuinte", 2: "Isento", 9: "Não contribuinte" }}
          />
          <Choice
            name="h.consumidor_final"
            title="Destino da compra"
            options={{ 0: "Revenda / industrialização", 1: "Consumo final" }}
          />
          <Choice
            name="h.presenca_comprador"
            title="Presença"
            options={{
              1: "Presencial",
              2: "Internet",
              3: "Telefone",
              5: "Presencial fora da loja",
              9: "Não presencial, outros",
            }}
          />
          <Choice
            name="h.modalidade_frete"
            title="Transporte"
            options={{
              0: "Contratado pelo remetente",
              1: "Contratado pelo destinatário",
              2: "Terceiros",
              3: "Próprio do remetente",
              4: "Próprio do destinatário",
              9: "Sem transporte",
            }}
          />
        </fieldset>
      ) : (
        <p>
          Balcão presencial, consumidor final sem identificação, sem entrega. Quite a venda antes de
          emitir.
        </p>
      )}
      <Extra name="h.extra" />
      {items.map((it, i) => (
        <fieldset key={it.codigo_produto} className="border-t pt-2">
          <legend>
            {it.name} · {it.codigo_produto}
          </legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {it.suggested && (
              <p className="col-span-full text-xs">
                Sugestões de nota autorizada. Confira a tributação e o CFOP desta operação.
              </p>
            )}
            <Inputs names={taxFields} prefix={"i" + i + "."} defaults={it} />
          </div>
          <Extra name={"i" + i + ".extra"} />
        </fieldset>
      ))}
      {payments.map(({ method, amount }, i) => (
        <fieldset key={i}>
          <legend>
            {method} · {money(amount)}
          </legend>
          <Choice
            name={"p" + i + ".forma_pagamento"}
            title="Meio de pagamento"
            options={methods[method] ?? {}}
          />
          {["PIX", "CARTAO"].includes(method) && (
            <Choice
              name={"p" + i + ".tipo_integracao"}
              title="Integração"
              options={{ 1: "Integrado", 2: "Não integrado" }}
            />
          )}
          <Extra name={"p" + i + ".extra"} />
        </fieldset>
      ))}
      <p className="text-xs">
        Confira a tributação com a contabilidade. Os impostos adicionais não são calculados
        automaticamente.
      </p>
      {(error || submit.error) && <p role="alert">{error || submit.error?.message}</p>}
      <button className="erp-btn erp-btn-primary" disabled={!enabled || submit.isPending}>
        {submit.isPending
          ? "Transmitindo…"
          : env === "production"
            ? "Emitir em produção"
            : "Enviar para homologação"}
      </button>
    </form>
  );
}

export function FiscalIssue({ order }: { order?: Order }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const [env, setEnv] = useState<"test" | "production">("test");
  const [model, setModel] = useState(user.role === "caixa" ? "nfce" : "nfe");
  const setup = useQuery({
    queryKey: ["fiscal-transmissions"],
    queryFn: () => apiGet<Setup>(base),
  });
  const action = useMutation({
    mutationFn: async ({ id, kind, reason }: { id: string; kind: string; reason?: string }) => {
      const url = base + "/" + id + "/";
      if (kind === "query" || kind === "cancel") {
        await apiPost(url + kind, reason ? { reason } : {});
        return;
      }
      const { fileName, base64 } = await apiGet<{ fileName: string; base64: string }>(
        url + "files/" + (kind === "cancelXml" ? "cancel" : kind),
      );
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], {
          type: "application/octet-stream",
        }),
      );
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    },
    onSettled: () => client.invalidateQueries(),
  });
  if (!setup.data)
    return (
      <p className="col-span-12" role="status">
        {setup.error?.message ?? "Consultando configuração fiscal…"}
      </p>
    );
  const s = setup.data;
  const current = s.documents.find((d) => d.orderId === order?.id && d.environment === env);
  const canIssue = user.role !== "financeiro";
  const ready = env === "test" ? s.test : s.production && s.approved.includes(model);
  return (
    <Panel className="col-span-12" title="Emissão e consulta · Focus NFe">
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-3">
          <p>
            Emitente {s.issuer || "não cadastrado"} · {s.state}
          </p>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Ambiente fiscal"
              className="erp-input"
              value={env}
              onChange={(e) => setEnv(e.target.value === "production" ? "production" : "test")}
            >
              <option value="test">Homologação · sem valor fiscal</option>
              <option value="production">Produção · valor fiscal</option>
            </select>
            <select
              aria-label="Modelo fiscal"
              className="erp-input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            >
              {user.role !== "caixa" && <option value="nfe">NF-e 55 · distribuição</option>}
              <option value="nfce">NFC-e 65 · balcão</option>
            </select>
          </div>
          {!ready && (
            <p role="status" className="border p-2">
              {env === "test"
                ? "Homologação indisponível. Configure o token de testes da Focus no servidor."
                : "Produção bloqueada. Confira a credencial, o CNPJ e a homologação deste modelo."}
            </p>
          )}
          {!canIssue ? (
            <p>Perfil financeiro com acesso para consulta.</p>
          ) : !order ? (
            <p>Selecione a venda em Pedido vinculado.</p>
          ) : current &&
            (!["REJECTED", "NOT_FOUND"].includes(current.status) || current.model !== model) ? (
            <p>Documento existente · {states[current.status]}. Acompanhe pelo histórico.</p>
          ) : (
            <Issue
              key={order.id + env + model}
              order={order}
              model={model}
              env={env}
              enabled={ready}
            />
          )}
        </section>
        <section className="space-y-2">
          <h3 className="font-semibold">
            Histórico de {env === "test" ? "homologação" : "produção"}
          </h3>
          {action.error && <p role="alert">{action.error.message}</p>}
          {!s.documents.some((d) => d.environment === env) && (
            <p>Nenhuma transmissão neste ambiente.</p>
          )}
          {s.documents
            .filter((d) => d.environment === env)
            .map((d) => {
              const button = (kind: string, title: string) => (
                <button
                  type="button"
                  className="erp-btn"
                  disabled={action.isPending}
                  onClick={() => {
                    const reason =
                      kind === "cancel"
                        ? window.prompt(
                            "Justificativa do cancelamento fiscal (15 a 255 caracteres). O pedido não será estornado automaticamente.",
                          )
                        : undefined;
                    if (kind === "cancel" && !reason) return;
                    action.mutate({ id: d.id, kind, reason: reason ?? undefined });
                  }}
                >
                  {title}
                </button>
              );
              return (
                <article key={d.id} className="erp-panel space-y-2 p-3 break-all">
                  <b>
                    {label(d.model)} · Pedido {d.orderId.slice(-6)} · {states[d.status]}
                  </b>{" "}
                  · {datePt(d.updatedAt)}
                  <p>
                    {d.accessKey} {d.protocol && " · Protocolo " + d.protocol}
                  </p>
                  <p role="status">{d.message}</p>
                  <div className="flex flex-wrap gap-1">
                    {canIssue &&
                      !["CANCELLED", "DENIED"].includes(d.status) &&
                      button("query", "Consultar")}
                    {d.protocol && button("xml", "XML")}
                    {d.danfe && d.status === "AUTHORIZED" && button("danfe", "DANFE")}
                    {d.status === "CANCELLED" && button("cancelXml", "XML do cancelamento")}
                    {d.status === "AUTHORIZED" &&
                      ["admin", "fiscal"].includes(user.role) &&
                      button("cancel", "Cancelar nota")}
                  </div>
                </article>
              );
            })}
        </section>
      </div>
    </Panel>
  );
}
