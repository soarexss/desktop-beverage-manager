import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { hash } from 'bcrypt';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { nfeFixture, RECIPIENT_CNPJ } from './fixtures/nfe.fixture';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
suite('Focus · PostgreSQL descartável e HTTP simulado', () => {
  let app: INestApplication,
    db: PrismaClient,
    orderId: string,
    companyId: string,
    previous: string | undefined,
    cookies: string[],
    sku: string;
  const origin = 'http://127.0.0.1:5188';
  const endpoint = '/v1/fiscal-transmissions';
  const { key, xml } = nfeFixture(Math.floor(Math.random() * 90000000) + 1);
  const testXml = xml
    .replaceAll('<tpAmb>1', '<tpAmb>2')
    .replace('<cStat>', '<nProt>123456789012345</nProt><cStat>');
  const cancelXml =
    '<procEventoNFe><retEvento><infEvento><tpAmb>2</tpAmb><chNFe>' +
    key +
    '</chNFe><nProt>123456789012346</nProt><tpEvento>110111</tpEvento><cStat>135</cStat></infEvento></retEvento></procEventoNFe>';
  const call = (path = '', method: 'get' | 'post' = 'post') =>
    request(app.getHttpServer() as Server)
      [method](endpoint + path)
      .set('Cookie', cookies)
      .set('Origin', origin);
  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    process.env.CORS_ORIGIN = origin;
    process.env.FOCUS_TEST_TOKEN = randomUUID();
    delete process.env.FOCUS_PRODUCTION_TOKEN;
    db = new PrismaClient();
    const email = randomUUID() + '@example.com',
      password = randomUUID();
    const admin = await db.user.create({
      data: {
        email,
        role: 'admin',
        name: 'Fiscal',
        passwordHash: await hash(password, 4),
      },
    });
    previous = (
      await db.company.findUnique({ where: { operationalKey: 'PRIMARY' } })
    )?.id;
    if (previous)
      await db.company.update({
        where: { id: previous },
        data: { operationalKey: null },
      });
    companyId = (
      await db.company.create({
        data: {
          document: '11222333000181',
          legalName: 'Teste',
          tradeName: 'Teste',
          operationalKey: 'PRIMARY',
          state: 'DF',
          taxRegime: 'SIMPLES_NACIONAL',
        },
      })
    ).id;
    const client = await db.client.upsert({
      where: { document: RECIPIENT_CNPJ },
      update: {},
      create: {
        document: RECIPIENT_CNPJ,
        tradeName: 'Teste',
        legalName: 'Teste',
        address: 'Teste',
        createdById: admin.id,
      },
    });
    sku = randomUUID();
    const product = await db.product.create({
      data: { name: 'Teste', price: 30, cost: 1, sku, minStock: 0 },
    });
    orderId = (
      await db.order.create({
        data: {
          sellerId: admin.id,
          clientId: client.id,
          status: 'CONFIRMED',
          totalAmount: 28,
          discountAmount: 2,
          items: {
            create: {
              productId: product.id,
              quantity: 1,
              unitPrice: 30,
              totalPrice: 30,
            },
          },
        },
      })
    ).id;
    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = mod.createNestApplication();
    configureApp(app);
    await app.init();
    const login = await request(app.getHttpServer() as Server)
      .post('/v1/auth/login')
      .set('Origin', origin)
      .send({ email, password })
      .expect(200);
    cookies = login.get('Set-Cookie')!.map((v) => v.split(';')[0]);
  }, 30000);
  afterAll(async () => {
    jest.restoreAllMocks();
    if (companyId) await db.company.delete({ where: { id: companyId } });
    if (previous)
      await db.company.update({
        where: { id: previous },
        data: { operationalKey: 'PRIMARY' },
      });
    await app?.close();
    await db.$disconnect();
  });
  const item = () => ({
    codigo_produto: sku,
    unidade_comercial: 'UN',
    codigo_ncm: '22021000',
    cfop: '6102',
    icms_origem: '0',
    icms_situacao_tributaria: '102',
    pis_situacao_tributaria: '07',
    cofins_situacao_tributaria: '07',
  });
  const draft = () => ({
    orderId,
    environment: 'test',
    confirmed: true,
    model: 'nfe',
    fields: {
      natureza_operacao: 'Venda',
      items: [item()],
      formas_pagamento: [{ forma_pagamento: '15' }],
      logradouro_destinatario: 'Rua',
      numero_destinatario: '1',
      bairro_destinatario: 'Centro',
      municipio_destinatario: 'Goiânia',
      uf_destinatario: 'GO',
      cep_destinatario: '74000000',
      indicador_inscricao_estadual_destinatario: '9',
      consumidor_final: '1',
      modalidade_frete: '3',
      presenca_comprador: '3',
    },
  });
  it('bloqueia produção, adulteração de totais e CFOP incompatível antes do envio', async () => {
    await call()
      .send({ ...draft(), environment: 'production' })
      .expect(503);
    await call()
      .send({ ...draft(), fields: { ...draft().fields, valor_total: 1 } })
      .expect(400);
    await call()
      .send({
        ...draft(),
        fields: { ...draft().fields, items: [{ ...item(), cfop: '5102' }] },
      })
      .expect(400);
  });
  it('serializa envio, recupera timeout, verifica protocolo, baixa XML e cancela sem alterar a venda', async () => {
    const http = jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('offline'));
    const results = await Promise.all([
      call().send(draft()),
      call().send(draft()),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(http).toHaveBeenCalledTimes(1);
    const d = await db.fiscalTransmission.findFirstOrThrow({
      where: { orderId },
    });
    expect(d.status).toBe('UNKNOWN');
    expect(d.payload).toMatchObject({
      valor_total: 28,
      valor_desconto: 2,
      local_destino: '2',
      formas_pagamento: [{ valor_pagamento: 28 }],
    });
    const path = '/' + d.id;
    const authorized = {
      status: 'autorizado',
      ref: d.reference,
      chave_nfe: 'NFe' + key,
      caminho_xml_nota_fiscal: '/arquivos/teste.xml',
      caminho_danfe: '/arquivos/teste.pdf',
    };
    http
      .mockResolvedValueOnce(Response.json(authorized))
      .mockResolvedValueOnce(new Response(xml));
    await call(path + '/query').expect(201);
    expect(
      (await db.fiscalTransmission.findUniqueOrThrow({ where: { id: d.id } }))
        .status,
    ).toBe('UNKNOWN');
    http
      .mockResolvedValueOnce(Response.json(authorized))
      .mockResolvedValueOnce(new Response(testXml));
    await call(path + '/query').expect(201);
    await call(path + '/files/xml', 'get').expect(200);
    http.mockResolvedValueOnce(new Response('%PDF-1.4'));
    await call(path + '/files/danfe', 'get').expect(200);
    await call(path + '/cancel')
      .send({ reason: 'curto' })
      .expect(400);
    http
      .mockResolvedValueOnce(
        Response.json({
          status: 'cancelado',
          caminho_xml_cancelamento: '/arquivos/cancel.xml',
        }),
      )
      .mockResolvedValueOnce(new Response(cancelXml));
    await call(path + '/cancel')
      .send({ reason: 'Desistência do cliente no balcão' })
      .expect(201);
    await call(path + '/files/cancel', 'get').expect(200);
    expect(await db.invoice.count({ where: { orderId } })).toBe(0);
    expect(
      (await db.order.findUniqueOrThrow({ where: { id: orderId } })).status,
    ).toBe('CONFIRMED');
    http.mockRestore();
  });
  it('NFC-e exige quitação e reutiliza referência após rejeição', async () => {
    const order = await db.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: true },
    });
    const sale = await db.order.create({
      data: {
        sellerId: order.sellerId,
        clientId: order.clientId,
        status: 'CONFIRMED',
        totalAmount: 30,
        items: {
          create: {
            productId: order.items[0].productId,
            quantity: 1,
            unitPrice: 30,
            totalPrice: 30,
          },
        },
      },
    });
    const body = {
      ...draft(),
      orderId: sale.id,
      model: 'nfce',
      fields: {
        natureza_operacao: 'Venda',
        items: [{ ...item(), cfop: '5102' }],
        formas_pagamento: [{ forma_pagamento: '20', tipo_integracao: '2' }],
      },
    };
    await call().send(body).expect(400);
    await db.payment.create({
      data: {
        orderId: sale.id,
        methodName: 'PIX',
        amount: 30,
        createdById: order.sellerId,
      },
    });
    const http = jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ status: 'erro_autorizacao' }))
      .mockResolvedValueOnce(
        Response.json({ status: 'processando_autorizacao' }, { status: 202 }),
      );
    await call().send(body).expect(201);
    await call().send(body).expect(201);
    const first = http.mock.calls[0][0] as URL;
    expect(first.href).toBe((http.mock.calls[1][0] as URL).href);
    expect(first.href).toContain('/v2/nfce?ref=');
    const doc = await db.fiscalTransmission.findFirstOrThrow({
      where: { orderId: sale.id },
    });
    const base = key.slice(0, 20) + '65' + key.slice(22, 43);
    const sum = [...base]
      .reverse()
      .reduce((s, v, i) => s + Number(v) * (2 + (i % 8)), 0);
    const access = base + (sum % 11 < 2 ? 0 : 11 - (sum % 11));
    const approved = testXml
      .replaceAll(key, access)
      .replace('<mod>55', '<mod>65')
      .replace('<vNF>28', '<vNF>30')
      .replace(
        '</NFe>',
        '<infNFeSupl><qrCode><![CDATA[https://example.com/q?a=1&b=2]]></qrCode></infNFeSupl></NFe>',
      );
    http
      .mockResolvedValueOnce(
        Response.json({
          status: 'autorizado',
          chave_nfe: access,
          caminho_xml_nota_fiscal: '/arquivos_development/n.xml',
        }),
      )
      .mockResolvedValueOnce(new Response(approved));
    await call('/' + doc.id + '/query').expect(201);
    expect(
      (await db.fiscalTransmission.findUniqueOrThrow({ where: { id: doc.id } }))
        .status,
    ).toBe('AUTHORIZED');
    http.mockRestore();
  });
});
