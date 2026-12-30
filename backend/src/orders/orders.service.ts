import { packFor } from '../products/packaging';
import { reverseOrder } from './reverse-order';
import { businessDay, creditSummary, schedule } from './credit';
import { Prisma, OrderStatus } from '@prisma/client';

import { serializable, stockInTransaction } from '../common/transaction';

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

import { Role } from '../common/enums/role.enum';
import { AuthenticatedUser } from '../common/interfaces/authenticated-user.interface';

import {
  CreateOrderDto,
  ReverseOrderDto,
  UpdateOrderStatusDto,
} from './dto/order.dto';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ordersRepository: OrdersRepository,
  ) {}

  findAll(user: AuthenticatedUser) {
    if (
      [Role.ADMIN, Role.CAIXA, Role.FINANCEIRO, Role.FISCAL].includes(user.role)
    ) {
      return this.ordersRepository.findAll({});
    }

    if (user.role === Role.VENDEDOR) {
      return this.ordersRepository.findAll({ sellerId: user.sub });
    }

    return this.ordersRepository.findAll({
      delivery: { deliveryPersonId: user.sub },
    });
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const order = await this.ordersRepository.findById(id);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (
      ![Role.ADMIN, Role.CAIXA, Role.FINANCEIRO, Role.FISCAL].includes(
        user.role,
      ) &&
      order.sellerId !== user.sub &&
      order.delivery?.deliveryPersonId !== user.sub
    ) {
      throw new ForbiddenException('You do not have access to this order');
    }

    return order;
  }

  async credit(id: string, user: AuthenticatedUser) {
    const client = await this.prisma.client.findUnique({ where: { id } });
    if (!client || client.status !== 'ACTIVE')
      throw new NotFoundException('Cliente indisponível');
    if (user.role === Role.VENDEDOR && client.createdById !== user.sub)
      throw new ForbiddenException();
    return creditSummary(this.prisma, client, businessDay());
  }

  async create(dto: CreateOrderDto, user: AuthenticatedUser) {
    const order = await serializable(this.prisma, async (tx) => {
      const existing = await tx.order.findUnique({
        where: { requestId: dto.requestId },
      });

      if (existing) {
        if (existing.sellerId !== user.sub) throw new ForbiddenException();

        return existing;
      }

      const client = await tx.client.findUnique({
        where: { id: dto.clientId },
      });

      if (!client || client.status !== 'ACTIVE')
        throw new BadRequestException('Cliente indisponível');

      if (user.role === Role.VENDEDOR && client.createdById !== user.sub)
        throw new ForbiddenException();

      if (
        new Set(
          dto.items.map((item) =>
            [
              item.productId,
              item.packaging ?? 'UN',
              item.priceTier ?? 'RETAIL',
            ].join(':'),
          ),
        ).size !== dto.items.length
      )
        throw new BadRequestException('Agrupe produtos repetidos no carrinho');

      const products = await tx.product.findMany({
        where: {
          id: { in: dto.items.map((item) => item.productId) },
          isActive: true,
        },
      });

      if (
        products.length !==
        new Set(dto.items.map((item) => item.productId)).size
      )
        throw new BadRequestException('Produto indisponível');

      const map = new Map(products.map((product) => [product.id, product]));

      const stock = new Map<string, Prisma.Decimal>();
      let subtotal = new Prisma.Decimal(0);
      const lines: (Prisma.OrderItemUncheckedCreateWithoutOrderInput & {
        unitsPerPackage: number;
        quantity: number;
      })[] = [];
      for (const item of dto.items) {
        const product = map.get(item.productId)!;
        const packaging = item.packaging ?? 'UN';
        const priceTier = item.priceTier ?? 'RETAIL';
        const pack = packFor(product, packaging, item.quantity);
        const unitPrice =
          priceTier === 'WHOLESALE' ? pack.wholesale : pack.retail;
        if (unitPrice == null)
          throw new BadRequestException(
            'Preço de atacado não cadastrado: ' + product.name,
          );
        const units = new Prisma.Decimal(item.quantity).mul(pack.units);
        const available =
          stock.get(product.id) ?? (await stockInTransaction(tx, product.id));
        if (available.lt(units))
          throw new BadRequestException(
            'Estoque insuficiente: ' + product.name,
          );
        stock.set(product.id, available.minus(units));
        const totalPrice = unitPrice.mul(item.quantity).toDecimalPlaces(2);
        subtotal = subtotal.plus(totalPrice);
        lines.push({
          productId: product.id,
          quantity: item.quantity,
          unitsPerPackage: pack.units,
          packaging,
          priceTier,
          unitPrice,
          totalPrice,
        });
      }

      const discount = new Prisma.Decimal(
        dto.discountAmount ?? 0,
      ).toDecimalPlaces(2);

      if (discount.greaterThan(subtotal))
        throw new BadRequestException('Desconto maior que o subtotal');

      const total = subtotal.minus(discount);

      const today = businessDay();
      const installments =
        dto.paymentMethod === 'PRAZO'
          ? schedule(total, dto.dueDates ?? [], today)
          : [];
      if (installments.length) {
        const credit = await creditSummary(tx, client, today);
        if (credit.overdue.gt(0))
          throw new BadRequestException('Cliente com parcelas vencidas');
        if (total.gt(credit.available))
          throw new BadRequestException('Limite de crédito insuficiente');
      } else if (dto.dueDates)
        throw new BadRequestException('Vencimentos exigem venda a prazo');

      const created = await tx.order.create({
        data: {
          requestId: dto.requestId,
          clientId: dto.clientId,
          sellerId: user.sub,
          status: 'CONFIRMED',

          totalAmount: total,
          discountAmount: discount,
          notes: dto.notes,

          items: {
            create: lines,
          },
        },
      });

      for (const item of lines)
        await tx.inventoryMovement.create({
          data: {
            productId: item.productId,
            type: 'OUTBOUND',
            quantity: new Prisma.Decimal(item.quantity).mul(
              item.unitsPerPackage,
            ),
            unitCost: map.get(item.productId)!.cost,
            reason: `Order ${created.id}`,
            createdById: user.sub,
          },
        });

      const title = {
        orderId: created.id,
        clientId: dto.clientId,
        type: 'RECEIVABLE' as const,
        createdById: user.sub,
      };
      if (installments.length) {
        await tx.financialTransaction.createMany({
          data: installments.map((part) => ({
            ...title,
            ...part,
            description: `Venda ${created.id} · parcela ${part.installmentNumber}/${part.installmentCount}`,
          })),
        });
      }
      const receivable = installments.length
        ? null
        : await tx.financialTransaction.create({
            data: {
              ...title,
              status: total.isZero() ? 'PAID' : 'PENDING',
              amount: total,
              description: `Venda ${created.id}`,
              dueDate: new Date(),
            },
          });

      // PIX/card require verification. Generating a QR code never confirms receipt.

      if (
        receivable &&
        dto.paymentMethod === 'DINHEIRO' &&
        total.greaterThan(0)
      ) {
        const cash = await tx.cashSession.findFirst({
          where: { openedById: user.sub, status: 'OPEN' },
        });

        if (!cash)
          throw new BadRequestException(
            'Abra seu caixa antes de receber em dinheiro',
          );

        await tx.payment.create({
          data: {
            orderId: created.id,
            financialTransactionId: receivable.id,
            amount: total,
            methodName: 'DINHEIRO',
            createdById: user.sub,
          },
        });

        await tx.cashMovement.create({
          data: {
            cashSessionId: cash.id,
            type: 'SALE',
            amount: total,
            methodName: 'DINHEIRO',
            description: `Venda ${created.id}`,
            reference: created.id,
            createdById: user.sub,
          },
        });

        await tx.financialTransaction.update({
          where: { id: receivable.id },
          data: { status: 'PAID', paidAt: new Date() },
        });
      }

      await tx.auditLog.create({
        data: {
          actorId: user.sub,
          action: 'orders.create',
          entityType: 'order',
          entityId: created.id,
        },
      });

      return created;
    });

    return this.findOne(order.id, user);
  }

  async reverse(id: string, dto: ReverseOrderDto, user: AuthenticatedUser) {
    await this.findOne(id, user);
    await serializable(this.prisma, (tx) =>
      reverseOrder(tx, id, dto, user.sub),
    );
    return this.findOne(id, user);
  }

  async updateStatus(
    id: string,
    dto: UpdateOrderStatusDto,
    user: AuthenticatedUser,
  ) {
    await this.findOne(id, user);

    if (user.role === Role.ENTREGADOR)
      throw new ForbiddenException('Atualize o status da entrega');

    await serializable(this.prisma, async (tx) => {
      const order = await tx.order.findUniqueOrThrow({
        where: { id },
        include: { items: true, payments: true, invoice: true, delivery: true },
      });

      if (order.status === dto.status) return;

      const transitions: Record<OrderStatus, string[]> = {
        DRAFT: [],
        CONFIRMED: ['DELIVERING', 'COMPLETED', 'CANCELLED'],
        DELIVERING: ['COMPLETED', 'CANCELLED'],
        COMPLETED: [],
        CANCELLED: [],
      };

      if (!transitions[order.status].includes(dto.status))
        throw new BadRequestException('Transição de pedido inválida');

      if (order.delivery && dto.status !== 'CANCELLED')
        throw new BadRequestException('Atualize pelo fluxo de entregas');
      if (dto.status === 'CANCELLED') {
        if (
          await tx.terminalCharge.count({
            where: {
              orderId: id,
              status: { in: ['CREATING', 'PENDING', 'REVIEW'] },
            },
          })
        )
          throw new BadRequestException(
            'Concilie ou cancele a cobrança da maquininha antes de cancelar o pedido',
          );
        if (
          order.payments.length ||
          (await tx.fiscalTransmission.count({
            where: {
              orderId: id,
              environment: 'production',
              status: { notIn: ['CANCELLED', 'REJECTED'] },
            },
          })) ||
          (order.invoice &&
            ['PROCESSING', 'AUTHORIZED'].includes(order.invoice.status))
        )
          throw new BadRequestException(
            'Pedido com pagamento ou nota: regularize a devolução/estorno antes do cancelamento',
          );

        for (const item of order.items)
          await tx.inventoryMovement.create({
            data: {
              productId: item.productId,
              type: 'INBOUND',
              quantity: item.quantity.mul(item.unitsPerPackage),
              reason: `Cancelamento ${id}`,
              createdById: user.sub,
            },
          });

        await tx.invoice.updateMany({
          where: { orderId: id, status: { in: ['PENDING', 'REJECTED'] } },
          data: { status: 'CANCELLED' },
        });
        await tx.financialTransaction.updateMany({
          where: { orderId: id },
          data: { status: 'CANCELLED' },
        });

        await tx.commission.updateMany({
          where: { orderId: id, status: 'PENDING' },
          data: { status: 'CANCELLED' },
        });

        await tx.delivery.updateMany({
          where: { orderId: id },
          data: { status: 'FAILED', notes: 'Pedido cancelado' },
        });
      }

      await tx.order.update({ where: { id }, data: { status: dto.status } });

      await tx.auditLog.create({
        data: {
          actorId: user.sub,
          action: 'orders.update_status',
          entityType: 'order',
          entityId: id,
          metadata: { status: dto.status },
        },
      });
    });

    return this.findOne(id, user);
  }
}
