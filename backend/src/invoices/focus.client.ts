import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { FiscalTransmission } from '@prisma/client';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { validAccessKey } from '../fiscal-imports/nfe-parser';

type Doc = Pick<
  FiscalTransmission,
  'environment' | 'model' | 'reference' | 'issuer' | 'payload' | 'accessKey'
>;
type Reply = Record<string, unknown>;
export function focusToken(env: string) {
  return env === 'test'
    ? process.env.FOCUS_TEST_TOKEN?.trim()
    : env === 'production'
      ? process.env.FOCUS_PRODUCTION_TOKEN?.trim()
      : undefined;
}
export function productionReady(issuer: string) {
  return (
    process.env.NODE_ENV === 'production' &&
    process.env.FOCUS_PRODUCTION_CNPJ === issuer &&
    !!focusToken('production') &&
    focusToken('test') !== focusToken('production')
  );
}
function check(ok: unknown): asserts ok {
  if (!ok)
    throw new ServiceUnavailableException(
      'Documento fiscal não confirmado pela Focus. Consulte novamente.',
    );
}
export function verifyXml(
  xml: string,
  doc: Doc,
  key: string,
  cancel = false,
): string {
  check(
    validAccessKey(key) &&
      key.slice(6, 20) === doc.issuer &&
      key.slice(20, 22) === (doc.model === 'nfe' ? '55' : '65'),
  );
  check(
    !/<!(?!\[CDATA\[)|__proto__|<constructor/i.test(xml) &&
      XMLValidator.validate(xml) === true,
  );
  const tree = new XMLParser({
    removeNSPrefix: true,
    ignoreAttributes: false,
    parseTagValue: false,
    processEntities: false,
  }).parse(xml) as {
    procEventoNFe?: { retEvento?: { infEvento?: Record<string, string> } };
    nfeProc?: {
      protNFe?: { infProt?: Record<string, string> };
      NFe?: {
        infNFe?: {
          '@_Id': string;
          ide: Record<string, string>;
          emit: Record<string, string>;
          dest?: Record<string, string>;
          total: { ICMSTot: Record<string, string> };
        };
      };
    };
  };
  const protocol = cancel
    ? tree.procEventoNFe?.retEvento?.infEvento
    : tree.nfeProc?.protNFe?.infProt;
  check(
    protocol?.chNFe === key &&
      protocol.tpAmb === (doc.environment === 'test' ? '2' : '1') &&
      /^\d{15}$/.test(protocol.nProt),
  );
  if (cancel)
    check(
      protocol.tpEvento === '110111' && ['135', '155'].includes(protocol.cStat),
    );
  else {
    const note = tree.nfeProc?.NFe?.infNFe;
    const payload = doc.payload as Reply;
    check(
      ['100', '150'].includes(protocol.cStat) &&
        note?.['@_Id'] === 'NFe' + key &&
        note.emit?.CNPJ === doc.issuer &&
        note.ide?.tpAmb === protocol.tpAmb &&
        note.ide.mod === key.slice(20, 22) &&
        Number(note.total?.ICMSTot?.vNF) === Number(payload.valor_total),
    );
    if (payload.cnpj_destinatario)
      check(note.dest?.CNPJ === payload.cnpj_destinatario);
    if (payload.cpf_destinatario)
      check(note.dest?.CPF === payload.cpf_destinatario);
  }
  return protocol.nProt;
}
@Injectable()
export class FocusClient {
  private async request(
    doc: Doc,
    path: string,
    method: string,
    body: unknown,
    file = false,
  ) {
    const token = focusToken(doc.environment);
    check(token);
    const base =
      doc.environment === 'test'
        ? 'https://homologacao.focusnfe.com.br'
        : 'https://api.focusnfe.com.br';
    const url = new URL(path, base);
    check(url.origin === base && !url.username && !url.password && !url.hash);
    if (file)
      check(
        !url.search &&
          !path.includes('..') &&
          /^\/(?:arquivos(?:_development)?\/[a-zA-Z0-9_./-]{1,520}|notas_fiscais_consumidor\/NFe\d{44}\.html)$/.test(
            url.pathname,
          ),
      );
    const res = await fetch(url, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(6500),
      headers: {
        Authorization: 'Basic ' + Buffer.from(token + ':').toString('base64'),
        Accept: file ? '*/*' : 'application/json',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    check(res.body);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      check(size <= (file ? 4 : 1) * 1024 * 1024);
      chunks.push(Buffer.from(chunk));
    }
    return { status: res.status, bytes: Buffer.concat(chunks) };
  }
  async file(doc: Doc, path: unknown) {
    check(typeof path === 'string' && path.length > 0);
    const result = await this.request(doc, path, 'GET', undefined, true);
    check(result.status === 200 && result.bytes.length);
    return result.bytes;
  }
  async send(doc: Doc, action: 'issue' | 'query' | 'cancel', reason?: string) {
    const path =
      '/v2/' +
      doc.model +
      (action === 'issue' ? '?ref=' : '/') +
      encodeURIComponent(doc.reference);
    const { status, bytes } = await this.request(
      doc,
      path,
      { issue: 'POST', query: 'GET', cancel: 'DELETE' }[action],
      action === 'issue'
        ? doc.payload
        : action === 'cancel'
          ? { justificativa: reason }
          : undefined,
    );
    const data = JSON.parse(bytes.toString() || '{}') as Reply;
    check(
      data &&
        typeof data === 'object' &&
        (!data.ref || data.ref === doc.reference) &&
        (!data.cnpj_emitente || data.cnpj_emitente === doc.issuer),
    );
    const message =
      [
        data.mensagem_sefaz,
        data.mensagem,
        ...(Array.isArray(data.erros)
          ? data.erros.map((e: Reply) => e.mensagem)
          : []),
      ]
        .filter((x) => typeof x === 'string')
        .join(' ')
        .slice(0, 600) || null;
    if (status >= 200 && status < 300) {
      if (data.status === 'autorizado' || data.status === 'cancelado') {
        const rawKey = data.chave_nfe ?? data.chave_nfce ?? doc.accessKey;
        check(typeof rawKey === 'string');
        const key = rawKey.replace(/^NFe/, '');
        check(!doc.accessKey || key === doc.accessKey);
        const cancelled = data.status === 'cancelado';
        const cancellationXml = cancelled
          ? (await this.file(doc, data.caminho_xml_cancelamento)).toString()
          : undefined;
        if (cancelled) verifyXml(cancellationXml!, doc, key, true);
        const xml =
          !doc.accessKey || !cancelled
            ? (await this.file(doc, data.caminho_xml_nota_fiscal)).toString()
            : undefined;
        const protocol = xml ? verifyXml(xml, doc, key) : undefined;
        return {
          status: cancelled ? 'CANCELLED' : 'AUTHORIZED',
          message,
          accessKey: key,
          xml,
          protocol,
          cancellationXml,
          danfePath:
            typeof data.caminho_danfe === 'string'
              ? data.caminho_danfe
              : undefined,
        };
      }
      if (!doc.accessKey && data.status === 'denegado')
        return { status: 'DENIED', message };
      if (!doc.accessKey && data.status === 'erro_autorizacao')
        return { status: 'REJECTED', message };
      if (data.status === 'processando_autorizacao' || status === 202)
        return { status: 'PROCESSING', message };
    }
    if (
      action === 'issue' &&
      [400, 422].includes(status) &&
      (data.codigo === 'erro_validacao' ||
        (!data.codigo && Array.isArray(data.erros) && data.erros.length > 0))
    )
      return { status: 'REJECTED', message };
    if (
      action === 'query' &&
      status === 404 &&
      !doc.accessKey &&
      data.codigo === 'nao_encontrado'
    )
      return { status: 'NOT_FOUND', message };
    if (action === 'cancel' && data.status === 'erro_cancelamento')
      return { status: 'AUTHORIZED', message };
    return {
      status: 'UNKNOWN',
      message: message ?? 'Consulte a situação na Focus antes de repetir.',
    };
  }
}
