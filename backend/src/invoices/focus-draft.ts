import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IsIn, IsObject, IsString, Length, Equals } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsEntityId } from '../common/dto/entity-id';
import {
  STATES,
  validCnpj,
  normalizeCnpj,
} from '../company-profile/company-validation';

export class IssueDto {
  @ApiProperty() @IsEntityId() orderId!: string;
  @ApiProperty({ enum: ['nfe', 'nfce'] }) @IsIn(['nfe', 'nfce']) model!:
    | 'nfe'
    | 'nfce';
  @ApiProperty({ enum: ['test', 'production'] })
  @IsIn(['test', 'production'])
  environment!: 'test' | 'production';
  @ApiProperty({ type: Object }) @IsObject() fields!: Record<string, unknown>;
  @ApiProperty() @Equals(true) confirmed!: boolean;
}
export class CancelDto {
  @ApiProperty() @IsString() @Length(15, 255) reason!: string;
}
export const saleInclude = {
  client: true,
  items: { include: { product: true }, orderBy: { id: 'asc' } },
  payments: { orderBy: { id: 'asc' } },
  delivery: true,
} as const;
type Sale = Prisma.OrderGetPayload<{ include: typeof saleInclude }>;
type Fields = Record<string, unknown>;
function requireField(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BadRequestException(message);
}
function required(f: Fields, key: string, pattern = /^.{1,120}$/) {
  const value = f[key];
  requireField(
    typeof value === 'string' && pattern.test(value),
    'Confira o campo ' + key,
  );
  return value;
}
function fields(
  input: unknown,
  pattern: RegExp,
): Record<string, string | number> {
  requireField(
    input && typeof input === 'object' && !Array.isArray(input),
    'Dados fiscais inválidos',
  );
  const result: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(input)) {
    requireField(
      pattern.test(key) &&
        ((typeof value === 'string' && value.length <= 500) ||
          (typeof value === 'number' && Number.isFinite(value))),
      'Campo fiscal inválido: ' + key,
    );
    if (value !== '') result[key] = value;
  }
  return result;
}
function validCpf(id: string) {
  if (!/^\d{11}$/.test(id) || /^(.)\1+$/.test(id)) return false;
  return [9, 10].every((n) => {
    const sum = [...id.slice(0, n)].reduce(
      (s, c, i) => s + Number(c) * (n + 1 - i),
      0,
    );
    return ((sum * 10) % 11) % 10 === Number(id[n]);
  });
}
export function buildDraft(
  order: Sale,
  issuer: string,
  uf: string,
  dto: IssueDto,
) {
  const { items, formas_pagamento: payments, ...rest } = dto.fields;
  const nfe = dto.model === 'nfe';
  requireField(
    order.totalAmount.gt(0) &&
      order.items.length &&
      !['DRAFT', 'CANCELLED'].includes(order.status),
    'Venda indisponível',
  );
  requireField(
    nfe || !order.delivery,
    'Para entrega, revise uma NF-e com destinatário.',
  );
  requireField(
    Array.isArray(items) && items.length === order.items.length,
    'Confira os itens da venda',
  );
  const header = fields(
    rest,
    /^(natureza_operacao|modalidade_frete|presenca_comprador|consumidor_final|informacoes_adicionais_contribuinte|indicador_inscricao_estadual_destinatario|inscricao_estadual_destinatario|logradouro_destinatario|numero_destinatario|bairro_destinatario|municipio_destinatario|uf_destinatario|cep_destinatario|complemento_destinatario|[a-z_]+_transportador|placa_veiculo|uf_veiculo|valor_(icms|pis|cofins|fcp|ibs|cbs)[a-z_]*)$/,
  );
  required(header, 'natureza_operacao', /^.{1,60}$/);
  let interstate = false;
  if (nfe) {
    const id = normalizeCnpj(order.client.document);
    requireField(
      (validCnpj(id) && /^\d{14}$/.test(id)) || validCpf(id),
      'Cadastre CPF ou CNPJ do cliente',
    );
    header[id.length === 11 ? 'cpf_destinatario' : 'cnpj_destinatario'] = id;
    header.nome_destinatario = order.client.legalName;
    for (const key of ['logradouro', 'numero', 'bairro', 'municipio'])
      required(header, key + '_destinatario');
    required(header, 'cep_destinatario', /^\d{8}$/);
    const target = required(header, 'uf_destinatario');
    requireField(STATES.includes(target), 'UF do cliente inválida');
    interstate = target !== uf;
    if (
      required(
        header,
        'indicador_inscricao_estadual_destinatario',
        /^[129]$/,
      ) === '1'
    )
      required(header, 'inscricao_estadual_destinatario', /^\d{2,14}$/);
    required(header, 'consumidor_final', /^[01]$/);
    required(header, 'modalidade_frete', /^[012349]$/);
    required(header, 'presenca_comprador', /^[0123459]$/);
  } else {
    requireField(
      !Object.keys(header).some(
        (k) => k.endsWith('_destinatario') || k.endsWith('_transportador'),
      ),
      'NFC-e de balcão sem destinatário',
    );
    Object.assign(header, {
      modalidade_frete: '9',
      consumidor_final: '1',
      presenca_comprador: '1',
      indicador_inscricao_estadual_destinatario: '9',
    });
  }
  let discount = order.discountAmount;
  const lines = order.items.map((item, i) => {
    const tax = fields(
      items[i],
      /^(codigo_produto|codigo_ncm|cfop|cest|unidade_comercial|codigo_barras(_tributavel)?|codigo_beneficio_fiscal|informacoes_adicionais_item|(icms|pis|cofins|ipi|fcp|ibs|cbs|is)_[a-z0-9_]+)$/,
    );
    requireField(
      tax.codigo_produto === item.product.sku,
      'Ordem ou SKU dos itens mudou. Recarregue.',
    );
    required(tax, 'codigo_ncm', /^\d{8}$/);
    required(tax, 'cfop', interstate ? /^6\d{3}$/ : /^5\d{3}$/);
    required(tax, 'icms_origem', /^[0-8]$/);
    required(tax, 'icms_situacao_tributaria', /^\d{2,3}$/);
    for (const k of ['pis', 'cofins'])
      required(tax, k + '_situacao_tributaria', /^\d{2}$/);
    if (tax.cest) required(tax, 'cest', /^\d{7}$/);
    const unit = required(tax, 'unidade_comercial', /^[A-Za-z0-9]{1,6}$/);
    const applied = Prisma.Decimal.min(discount, item.totalPrice);
    discount = discount.minus(applied);
    return {
      ...tax,
      numero_item: i + 1,
      descricao: item.product.name,
      quantidade_comercial: item.quantity.toNumber(),
      valor_unitario_comercial: item.unitPrice.toNumber(),
      valor_bruto: item.totalPrice.toNumber(),
      valor_desconto: applied.toNumber(),
      unidade_comercial: item.unitsPerPackage > 1 ? item.packaging : unit,
      unidade_tributavel: item.unitsPerPackage > 1 ? 'UN' : unit,
      quantidade_tributavel: item.quantity.mul(item.unitsPerPackage).toNumber(),
      valor_unitario_tributavel: item.unitPrice
        .div(item.unitsPerPackage)
        .toDecimalPlaces(10)
        .toNumber(),
      inclui_no_total: 1,
    };
  });
  const subtotal = order.items.reduce(
    (s, i) => s.plus(i.totalPrice),
    new Prisma.Decimal(0),
  );
  requireField(
    subtotal.minus(order.discountAmount).equals(order.totalAmount) &&
      discount.isZero(),
    'Totais inconsistentes',
  );
  const balance = order.payments.reduce(
    (s, p) => s.minus(p.amount),
    order.totalAmount,
  );
  requireField(
    !balance.isNegative() && (nfe || balance.isZero()),
    'Confira o pagamento. NFC-e exige quitação.',
  );
  requireField(
    Array.isArray(payments) &&
      payments.length === order.payments.length + (balance.gt(0) ? 1 : 0),
    'Pagamentos alterados. Recarregue.',
  );
  const forms = payments.map((p, i) => {
    const payment = order.payments[i];
    const form = fields(
      p,
      /^(forma_pagamento|tipo_integracao|cnpj_credenciadora|bandeira_operadora|numero_autorizacao|descricao_pagamento)$/,
    );
    const code = required(form, 'forma_pagamento', /^\d{2}$/);
    const options: Record<string, string[]> = {
      DINHEIRO: ['01'],
      PIX: ['17', '20'],
      CARTAO: ['03', '04'],
      PRAZO: ['14', '15', '18', '21', '99'],
    };
    requireField(
      options[payment?.methodName ?? 'PRAZO']?.includes(code),
      'Confira a forma fiscal do pagamento',
    );
    if (['03', '04', '17', '20'].includes(code))
      required(form, 'tipo_integracao', /^[12]$/);
    return {
      ...form,
      valor_pagamento: (payment?.amount ?? balance).toNumber(),
    };
  });
  return {
    ...header,
    cnpj_emitente: issuer,
    local_destino: interstate ? '2' : '1',
    tipo_documento: 1,
    finalidade_emissao: 1,
    data_emissao:
      new Date(Date.now() - 10800000).toISOString().slice(0, 19) + '-03:00',
    valor_produtos: subtotal.toNumber(),
    valor_desconto: order.discountAmount.toNumber(),
    valor_total: order.totalAmount.toNumber(),
    items: lines,
    formas_pagamento: forms,
  };
}
