import { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import { dynamo } from "../lib/dynamodb";
import { internalError, notFound, ok } from "../lib/response";
import { withCors } from "../common/cors";
import { invokeLambda, productsFn } from "../lib/lambdaInvoke";
import type { Order } from "../types/order";

const ORDERS_TABLE = process.env.ORDERS_TABLE!;

async function fetchSellerProductIds(sellerId: string): Promise<string[] | null> {
  try {
    const res = await invokeLambda<{ products: Array<{ productId: string }> }>(
      productsFn("listProductsBySeller"),
      { pathParameters: { sellerId } }
    );
    if (res.statusCode !== 200) {
      console.error(`fetchSellerProductIds failed: status ${res.statusCode}`, res.body);
      return null;
    }
    return res.body.products.map((p) => p.productId);
  } catch (err) {
    console.error("fetchSellerProductIds exception:", err);
    return null;
  }
}

async function listOrdersBySellerHandler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  try {
    const sellerId = event.pathParameters?.sellerId;
    if (!sellerId) {
      return notFound("Seller not found");
    }

    // 1. Obtener los productIds del vendedor desde Taller-Products
    const productIds = await fetchSellerProductIds(sellerId);
    if (productIds === null) {
      return internalError("Could not fetch seller products");
    }

    if (productIds.length === 0) {
      return ok({ orders: [] });
    }

    const productIdSet = new Set(productIds);

    // 2. Scan de todas las órdenes y filtrar en código las que contengan
    //    al menos un producto del vendedor.
    //    Nota educativa: en producción, un GSI sobre sellerId evitaría el Scan.
    const orders: Order[] = [];
    let lastKey: Record<string, unknown> | undefined;

    do {
      const result = await dynamo.send(
        new ScanCommand({
          TableName: ORDERS_TABLE,
          ExclusiveStartKey: lastKey,
        })
      );

      for (const item of result.Items ?? []) {
        const order = item as Order;
        const belongsToSeller = order.items.some((i) => productIdSet.has(i.productId));
        if (belongsToSeller) {
          orders.push(order);
        }
      }

      lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (lastKey);

    // Más recientes primero
    orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return ok({ orders });
  } catch (err) {
    console.error("listOrdersBySeller error:", err);
    return internalError();
  }
}

export const listOrdersBySeller = withCors(listOrdersBySellerHandler);
