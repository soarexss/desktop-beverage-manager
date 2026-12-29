import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, FiscalTransmission } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { serializable } from '../common/transaction';
import { AuthenticatedUser } from '../common/interfaces/authenticated-user.interface';
import { validCnpj } from '../company-profile/company-validation';
import { Role } from '../common/enums/role.enum';
import { FocusClient, focusToken, productionReady } from './focus.client';
import { IssueDto, saleInclude, buildDraft } from './focus-draft';

const summary = {
  id: true,
  orderId: true,
  environment: true,
  model: true,
  issuer: true,
  reference: true,
  status: true,
  message: true,
  accessKey: true,
  protocol: true,
  updatedAt: true,
  danfePath: true,
};
const metadata = (
  d: Pick<FiscalTransmission, 'id' | 'environment' | 'model' | 'status'>,
  actorId: string,
  action: string,
) => ({
  actorId,
  entityType: 'fiscalTransmission',
  entityId: d.id,
  action: 'focus.' + action,
  metadata: { environment: d.environment, model: d.model, status: d.status },
});
@Injectable()
export class TransmissionsService {
  constructor(
    private db: PrismaService,
    private focus: FocusClient,
  ) {}
  async list(user: AuthenticatedUser) {
    const company = await this.db.company.findUnique({
      where: { operationalKey: 'PRIMARY' },
    });
    const issuer = company?.document ?? '';
    const docs = await this.db.fiscalTransmission.findMany({
      where: user.role === Role.CAIXA ? { model: 'nfce' } : {},
      select: summary,
      orderBy: { updatedAt: 'desc' },
    });
    return {
      issuer,
      state: company?.state,
      test: !!focusToken('test'),
      production: productionReady(issuer),
      approved: [
        ...new Set(
          docs
            .filter(
              (d) =>
                d.issuer === issuer && d.environment === 'test' && d.protocol,
            )
            .map((d) => d.model),
        ),
      ],
      documents: docs.map(({ danfePath, ...d }) => ({
        ...d,
        danfe: !!danfePath,
      })),
    };
  }
  async draft(orderId: string, model: string) {
    const order = await this.db.order.findUnique({
      where: { id: orderId },
      include: saleInclude,
    });
    if (!order || !['nfe', 'nfce'].includes(model))
      throw new NotFoundException();
    const profile = await this.db.company.findUnique({
      where: { operationalKey: 'PRIMARY' },
      select: { document: true },
    });
    const previous = profile
      ? await this.db.fiscalTransmission.findMany({
          where: {
            issuer: profile.document,
            environment: 'production',
            model,
            status: 'AUTHORIZED',
            order: {
              items: {
                some: {
                  productId: { in: order.items.map((i) => i.productId) },
                },
              },
            },
          },
          select: { payload: true },
          orderBy: { updatedAt: 'desc' },
          take: 30,
        })
      : [];
    const presets = new Map<string, Record<string, string>>();
    for (const row of previous) {
      const taxLines = (row.payload as Prisma.JsonObject)
        .items as Prisma.JsonObject[];
      for (const line of taxLines) {
        const sku = line.codigo_produto as string;
        if (presets.has(sku)) continue;
        const values: Record<string, string> = {};
        for (const name of [
          'icms_origem',
          'icms_situacao_tributaria',
          'pis_situacao_tributaria',
          'cofins_situacao_tributaria',
          'cest',
          'codigo_ncm',
          'unidade_comercial',
        ]) {
          const value = line[name];
          if (typeof value === 'string') values[name] = value;
        }
        presets.set(sku, values);
      }
    }
    const registry = await this.db.registryEntry.findMany({
      where: {
        id: {
          in: order.items.flatMap((i) =>
            [i.product.ncmId, i.product.cfopId, i.product.unitId].filter(
              (id): id is string => !!id,
            ),
          ),
        },
      },
    });
    const code = (id: string | null) =>
      registry.find((r) => r.id === id)?.code ?? '';
    const paid = order.payments.reduce(
      (s, p) => s.plus(p.amount),
      new Prisma.Decimal(0),
    );
    const methods = order.payments.map((p) => ({
      method: p.methodName,
      amount: p.amount.toFixed(2),
    }));
    if (paid.lt(order.totalAmount))
      methods.push({
        method: 'PRAZO',
        amount: order.totalAmount.minus(paid).toFixed(2),
      });
    return {
      methods,
      items: order.items.map(({ product: p }) => ({
        name: p.name,
        codigo_produto: p.sku,
        ...presets.get(p.sku),
        suggested: presets.has(p.sku),
        codigo_ncm: code(p.ncmId) || presets.get(p.sku)?.codigo_ncm || '',
        cfop: code(p.cfopId),
        unidade_comercial:
          code(p.unitId) || presets.get(p.sku)?.unidade_comercial || '',
      })),
    };
  }
  async issue(dto: IssueDto, user: AuthenticatedUser) {
    const doc = await serializable(this.db, async (tx) => {
      const company = await tx.company.findUnique({
        where: { operationalKey: 'PRIMARY' },
      });
      if (
        !company?.state ||
        !company.taxRegime ||
        !validCnpj(company.document) ||
        !/^\d{14}$/.test(company.document)
      )
        throw new BadRequestException(
          'Confira CNPJ numérico, regime e UF da empresa.',
        );
      const issuer = company.document;
      const { model, environment, orderId } = dto;
      if (user.role === Role.CAIXA && model !== 'nfce')
        throw new ForbiddenException();
      if (!focusToken(environment))
        throw new ServiceUnavailableException(
          'Configure a credencial Focus deste ambiente.',
        );
      if (
        environment === 'production' &&
        (!productionReady(issuer) ||
          !(await tx.fiscalTransmission.count({
            where: {
              issuer,
              model,
              environment: 'test',
              protocol: { not: null },
            },
          })))
      )
        throw new ForbiddenException(
          'Ative produção no servidor e homologue este modelo para o CNPJ.',
        );
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { ...saleInclude, invoice: true },
      });
      if (!order) throw new NotFoundException();
      if (
        order.invoice &&
        ['AUTHORIZED', 'PROCESSING'].includes(order.invoice.status)
      )
        throw new ConflictException('Pedido já vinculado a uma emissão.');
      const old = await tx.fiscalTransmission.findUnique({
        where: { orderId_environment: { orderId, environment } },
      });
      if (
        old &&
        (old.model !== model ||
          old.issuer !== issuer ||
          !['REJECTED', 'NOT_FOUND'].includes(old.status) ||
          old.accessKey ||
          (old.leaseUntil && old.leaseUntil > new Date()))
      )
        throw new ConflictException(
          'Documento existente. Consulte a situação antes de emitir.',
        );
      const payload = buildDraft(order, issuer, company.state, dto);
      const state = {
        payload,
        status: 'PROCESSING',
        message: null,
        lease: randomUUID(),
        leaseUntil: new Date(Date.now() + 40000),
      };
      const d = old
        ? await tx.fiscalTransmission.update({
            where: { id: old.id },
            data: state,
          })
        : await tx.fiscalTransmission.create({
            data: {
              ...state,
              issuer,
              orderId,
              environment,
              model,
              reference: randomUUID(),
            },
          });
      await tx.auditLog.create({ data: metadata(d, user.sub, 'issue') });
      return d;
    });
    return this.run(doc, user, 'issue');
  }
  async operate(id: string, user: AuthenticatedUser, reason?: string) {
    const doc = await serializable(this.db, async (tx) => {
      const d = await tx.fiscalTransmission.findUnique({ where: { id } });
      if (!d) throw new NotFoundException();
      if (user.role === Role.CAIXA && d.model !== 'nfce')
        throw new ForbiddenException();
      if (
        d.status === 'CANCELLED' ||
        d.status === 'DENIED' ||
        (reason && d.status !== 'AUTHORIZED') ||
        (d.leaseUntil && d.leaseUntil > new Date())
      )
        throw new ConflictException('Operação indisponível neste estado.');
      if (
        !focusToken(d.environment) ||
        (reason && d.environment === 'production' && !productionReady(d.issuer))
      )
        throw new ForbiddenException(
          'Confira a configuração do ambiente fiscal.',
        );
      await tx.auditLog.create({
        data: {
          ...metadata(d, user.sub, reason ? 'cancel' : 'query'),
          ...(reason ? { metadata: { reason } } : {}),
        },
      });
      return tx.fiscalTransmission.update({
        where: { id },
        data: { lease: randomUUID(), leaseUntil: new Date(Date.now() + 40000) },
      });
    });
    return this.run(doc, user, reason ? 'cancel' : 'query', reason);
  }
  private async run(
    doc: FiscalTransmission,
    user: AuthenticatedUser,
    action: 'issue' | 'query' | 'cancel',
    reason?: string,
  ) {
    const result = await this.focus.send(doc, action, reason).catch(() => ({
      status: 'UNKNOWN',
      message:
        'Sem confirmação ou XML inválido. Consulte novamente antes de repetir.',
    }));
    return serializable(this.db, async (tx) => {
      const changed = await tx.fiscalTransmission.updateMany({
        where: { id: doc.id, lease: doc.lease },
        data: { ...result, lease: null, leaseUntil: null },
      });
      if (!changed.count)
        throw new ConflictException('Consulta mais recente em andamento.');
      if (
        doc.environment === 'production' &&
        ['AUTHORIZED', 'CANCELLED'].includes(result.status)
      ) {
        const data = {
          status: result.status as 'AUTHORIZED' | 'CANCELLED',
          externalReference: doc.reference,
          accessKey: 'accessKey' in result ? result.accessKey : doc.accessKey,
          processedAt: new Date(),
          rejectionReason: null,
          xmlContent: null,
        };
        await tx.invoice.upsert({
          where: { orderId: doc.orderId },
          create: { orderId: doc.orderId, issuedById: user.sub, ...data },
          update: data,
        });
      }
      await tx.auditLog.create({
        data: metadata({ ...doc, status: result.status }, user.sub, 'result'),
      });
      return { status: result.status, message: result.message };
    });
  }
  async download(id: string, kind: string, user: AuthenticatedUser) {
    const d = await this.db.fiscalTransmission.findUnique({ where: { id } });
    if (!d || !d.accessKey || !['xml', 'cancel', 'danfe'].includes(kind))
      throw new NotFoundException();
    if (user.role === Role.CAIXA && d.model !== 'nfce')
      throw new ForbiddenException();
    let data: Buffer;
    let extension = 'xml';
    if (kind === 'danfe') {
      if (!d.danfePath || d.status !== 'AUTHORIZED')
        throw new NotFoundException();
      data = await this.focus.file(d, d.danfePath).catch(() => {
        throw new ServiceUnavailableException('DANFE indisponível');
      });
      extension = data.subarray(0, 5).toString() === '%PDF-' ? 'pdf' : 'html';
      if (
        extension === 'html' &&
        (d.model !== 'nfce' || !/<html/i.test(data.toString()))
      )
        throw new ServiceUnavailableException('Formato de DANFE inválido');
    } else {
      const xml = kind === 'xml' ? d.xml : d.cancellationXml;
      if (!xml) throw new NotFoundException();
      data = Buffer.from(xml);
    }
    await this.db.auditLog.create({
      data: metadata(d, user.sub, 'download.' + kind),
    });
    return {
      fileName: [d.environment, d.accessKey, kind].join('-') + '.' + extension,
      base64: data.toString('base64'),
    };
  }
}
