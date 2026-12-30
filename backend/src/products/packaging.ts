import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateNested,
  IsObject,
} from 'class-validator';

export const packagingOptions = ['UN', 'FD', 'CX'] as const;
export type Packaging = (typeof packagingOptions)[number];

export class PackDto {
  @IsInt()
  @Min(2)
  @Max(10000)
  units!: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9999999999.99)
  retail!: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9999999999.99)
  wholesale?: number;
}

export class PackagesDto {
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PackDto)
  FD?: PackDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PackDto)
  CX?: PackDto;
}

export function packFor(
  product: {
    packages: Prisma.JsonValue;
    price: Prisma.Decimal;
    wholesalePrice: Prisma.Decimal | null;
  },
  code: Packaging,
  quantity: number,
) {
  const config = (product.packages as PackagesDto | null)?.[
    code === 'FD' ? 'FD' : 'CX'
  ];
  if (code === 'UN')
    return {
      units: 1,
      retail: product.price,
      wholesale: product.wholesalePrice,
    };
  if (!config || !Number.isInteger(quantity))
    throw new BadRequestException(
      'Selecione uma embalagem cadastrada e uma quantidade inteira',
    );
  return {
    units: config.units,
    retail: new Prisma.Decimal(config.retail),
    wholesale:
      config.wholesale == null ? null : new Prisma.Decimal(config.wholesale),
  };
}
