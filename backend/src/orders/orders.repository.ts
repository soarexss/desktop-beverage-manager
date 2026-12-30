import { Injectable } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';

@Injectable()
export class OrdersRepository {
  constructor(private readonly prisma: PrismaService) {}

  createOrder(data: Prisma.OrderCreateInput) {
    return this.prisma.order.create({
      data,
      include: {
        items: true,
      },
    });
  }

  findAll(where: Record<string, unknown>) {
    return this.prisma.order.findMany({
      where,
      include: {
        client: true,
        financialTransactions: {
          where: { installmentNumber: { not: null } },
          select: {
            installmentNumber: true,
            installmentCount: true,
            dueDate: true,
            amount: true,
          },
          orderBy: { installmentNumber: 'asc' },
        },
        seller: {
          select: { id: true, name: true, email: true },
        },
        items: {
          include: { product: true },
        },
        delivery: true,
        invoice: true,
        reversal: {
          select: {
            id: true,
            refundAmount: true,
            refundTitleId: true,
            createdAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  findById(id: string) {
    return this.prisma.order.findUnique({
      where: { id },
      include: {
        client: true,
        financialTransactions: {
          where: { installmentNumber: { not: null } },
          select: {
            installmentNumber: true,
            installmentCount: true,
            dueDate: true,
            amount: true,
          },
          orderBy: { installmentNumber: 'asc' },
        },
        seller: { select: { id: true, name: true, email: true } },
        items: {
          include: { product: true },
        },
        delivery: true,
        invoice: true,
        reversal: {
          select: {
            id: true,
            refundAmount: true,
            refundTitleId: true,
            createdAt: true,
          },
        },
      },
    });
  }

  updateStatus(id: string, status: OrderStatus) {
    return this.prisma.order.update({
      where: { id },
      data: { status },
    });
  }
}
