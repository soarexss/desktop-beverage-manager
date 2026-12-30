import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ReverseOrderDto } from './dto/order.dto';

export async function reverseOrder(
  tx: Prisma.TransactionClient,
  id: string,
  dto: ReverseOrderDto,
  actor: string,
) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id },
    include: { items: true, invoice: true, reversal: true },
  });
  if (
    order.reversal?.requestId === dto.requestId &&
    order.reversal.createdById === actor
  )
    return;
  if (order.reversal || !['CONFIRMED', 'COMPLETED'].includes(order.status))
    throw new BadRequestException(
      'Pedido indisponível para devolução integral',
    );
  if (
    await tx.orderReversal.findUnique({ where: { requestId: dto.requestId } })
  )
    throw new BadRequestException('Identificador de devolução já utilizado');
  if (
    await tx.delivery.count({
      where: { orderId: id, status: { in: ['IN_ROUTE'] } },
    })
  )
    throw new BadRequestException(
      'Finalize a entrega antes de devolver o pedido',
    );
  if (
    await tx.terminalCharge.count({
      where: { orderId: id, status: { in: ['CREATING', 'PENDING', 'REVIEW'] } },
    })
  )
    throw new BadRequestException(
      'Concilie a cobrança da maquininha antes da devolução',
    );
  if (
    (order.invoice &&
      ['PROCESSING', 'AUTHORIZED'].includes(order.invoice.status)) ||
    (await tx.fiscalTransmission.count({
      where: {
        orderId: id,
        environment: 'production',
        status: { notIn: ['CANCELLED', 'REJECTED', 'DENIED'] },
      },
    }))
  )
    throw new BadRequestException(
      'Regularize o documento fiscal antes de devolver este pedido',
    );

  const received = await tx.payment.aggregate({
    where: { orderId: id },
    _sum: { amount: true },
  });
  const refundAmount = received._sum.amount ?? new Prisma.Decimal(0);
  const title = refundAmount.gt(0)
    ? await tx.financialTransaction.create({
        data: {
          type: 'PAYABLE',
          clientId: order.clientId,
          amount: refundAmount,
          dueDate: new Date(),
          description: 'Estorno da venda ' + id,
          createdById: actor,
        },
      })
    : null;

  const reversal = await tx.orderReversal.create({
    data: {
      orderId: id,
      requestId: dto.requestId,
      reason: dto.reason,
      externalReference: dto.externalReference,
      refundAmount,
      refundTitleId: title?.id,
      createdById: actor,
    },
  });
  await tx.inventoryMovement.createMany({
    data: order.items.map((item) => ({
      productId: item.productId,
      type: 'INBOUND',
      quantity: item.quantity.mul(item.unitsPerPackage),
      reason: 'Devolução ' + reversal.id,
      createdById: actor,
    })),
  });
  await tx.financialTransaction.updateMany({
    where: { orderId: id, status: { in: ['PENDING', 'OVERDUE'] } },
    data: { status: 'CANCELLED' },
  });
  await tx.invoice.updateMany({
    where: { orderId: id, status: { in: ['PENDING', 'REJECTED'] } },
    data: { status: 'CANCELLED' },
  });
  await tx.commission.updateMany({
    where: { orderId: id, status: 'PENDING' },
    data: { status: 'CANCELLED' },
  });
  await tx.delivery.updateMany({
    where: { orderId: id, status: { in: ['PENDING', 'ASSIGNED'] } },
    data: { status: 'FAILED', notes: 'Pedido devolvido' },
  });
  await tx.order.update({ where: { id }, data: { status: 'CANCELLED' } });
  await tx.auditLog.create({
    data: {
      actorId: actor,
      action: 'orders.reverse',
      entityType: 'order',
      entityId: id,
      metadata: { reversalId: reversal.id },
    },
  });
}
