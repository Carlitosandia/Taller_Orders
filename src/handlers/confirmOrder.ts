import { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { dynamo } from "../lib/dynamodb";
import { badRequest, forbidden, internalError, notFound, ok } from "../lib/response";
import { withCors } from "../common/cors";
import { invokeLambda, productsFn } from "../lib/lambdaInvoke";
import type { Order } from "../types/order";

const ORDERS_TABLE = process.env.ORDERS_TABLE!;

async function confirmOrderHandler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  try {
    const orderId = event.pathParameters?.id;
    if (!orderId) {
      return notFound("Order not found");
    }

    const callerId = event.requestContext.authorizer?.userId as string;

    const existing = await dynamo.send(
      new GetCommand({ TableName: ORDERS_TABLE, Key: { orderId } })
    );

    if (!existing.Item) {
      return notFound("Order not found");
    }

    const order = existing.Item as Order;

    // Solo se pueden confirmar órdenes en estado pending
    if (order.status !== "pending") {
      return badRequest(`Cannot confirm an order with status "${order.status}"`);
    }

    // Solo un vendedor con productos en la orden puede confirmarla
    const res = await invokeLambda<{ products: Array<{ productId: string }> }>(
      productsFn("listProductsBySeller"),
      { pathParameters: { sellerId: callerId } }
    );
    const sellerProductIds = new Set(
      res.statusCode === 200 ? res.body.products.map((p) => p.productId) : []
    );
    const isSeller = order.items.some((i) => sellerProductIds.has(i.productId));

    if (!isSeller) {
      return forbidden("Only a seller with products in this order can confirm it");
    }

    await dynamo.send(
      new UpdateCommand({
        TableName: ORDERS_TABLE,
        Key: { orderId },
        UpdateExpression: "SET #status = :status, updatedAt = :updatedAt",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":status": "confirmed",
          ":updatedAt": new Date().toISOString(),
        },
      })
    );

    return ok({ message: "Order confirmed successfully" });
  } catch (err) {
    console.error("confirmOrder error:", err);
    return internalError();
  }
}

export const confirmOrder = withCors(confirmOrderHandler);
