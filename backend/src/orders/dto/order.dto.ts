import { packagingOptions, type Packaging } from '../../products/packaging';
import { MaxLength, Length } from 'class-validator';
import { OrderStatus as OrderStatusDto } from '@prisma/client';
import { Matches, IsUUID, IsIn, ArrayMaxSize } from 'class-validator';
import { IsEntityId } from '../../common/dto/entity-id';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export { OrderStatusDto };

export class CreateOrderItemDto {
  @IsEntityId()
  productId!: string;

  @IsOptional()
  @IsIn(packagingOptions)
  packaging?: Packaging;

  @IsOptional()
  @IsIn(['RETAIL', 'WHOLESALE'])
  priceTier?: 'RETAIL' | 'WHOLESALE';

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  quantity!: number;
}

export class CreateOrderDto {
  @IsUUID()
  requestId!: string;

  @IsIn(['DINHEIRO', 'PIX', 'CARTAO', 'PRAZO'])
  paymentMethod!: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(24)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { each: true })
  dueDates?: string[];

  @IsEntityId()
  clientId!: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  discountAmount?: number = 0;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderItemDto)
  items!: CreateOrderItemDto[];

  @IsOptional()
  @IsString()
  notes?: string;
}

export class ReverseOrderDto {
  @IsUUID()
  requestId!: string;

  @IsString()
  @Length(5, 500)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  externalReference?: string;
}

export class UpdateOrderStatusDto {
  @IsEnum(OrderStatusDto)
  status!: OrderStatusDto;
}
