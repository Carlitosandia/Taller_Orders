import { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { dynamo } from "../lib/dynamodb";
import { badRequest, forbidden, internalError, notFound, ok } from "../lib/response";
import { withCors } from "../common/cors";
import { invokeLambda, productsFn } from "../lib/lambdaInvoke";
import type { Order } from "../types/order";

const ORDERS_TABLE = process.env.ORDERS_TABLE!;
const SQS_QUEUE_URL = process.env.SQS_QUEUE_URL!;
const isLocal = process.env.STAGE === "local";

const sqs = new SQSClient(
  isLocal
    ? { endpoint: "http://localhost:4566", region: "us-east-1" }
    : {}
);

async function cancelOrderHandler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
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
    const isBuyer = order.userId === callerId;

    if (!isBuyer) {
      // Verificar si el caller es un vendedor con productos en la orden
      const res = await invokeLambda<{ products: Array<{ productId: string }> }>(
        productsFn("listProductsBySeller"),
        { pathParameters: { sellerId: callerId } }
      );
      const sellerProductIds = new Set(
        res.statusCode === 200 ? res.body.products.map((p) => p.productId) : []
      );
      const isSeller = order.items.some((i) => sellerProductIds.has(i.productId));
      if (!isSeller) {
        return forbidden("You can only cancel orders you placed or that contain your products");
      }
    }

    // Solo se pueden cancelar órdenes en estado pending
    if (existing.Item.status !== "pending") {
      return badRequest(`Cannot cancel an order with status "${existing.Item.status}"`);
    }

    const now = new Date().toISOString();

    await dynamo.send(
      new UpdateCommand({
        TableName: ORDERS_TABLE,
        Key: { orderId },
        UpdateExpression: "SET #status = :status, updatedAt = :updatedAt",
        // status es palabra reservada en DynamoDB
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":status": "cancelled", ":updatedAt": now },
      })
    );

    // Publicar evento de cancelación a SQS para que Taller-Notifications reaccione
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: SQS_QUEUE_URL,
        MessageBody: JSON.stringify({
          eventType: "ORDER_CANCELLED",
          orderId,
          userId: existing.Item.userId,
        }),
      })
    );

    return ok({ message: "Order cancelled successfully" });
  } catch (err) {
    console.error("cancelOrder error:", err);
    return internalError();
  }
}

export const cancelOrder = withCors(cancelOrderHandler);
