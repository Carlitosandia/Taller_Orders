import { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { dynamo } from "../lib/dynamodb";
import { forbidden, internalError, notFound, ok } from "../lib/response";
import { withCors } from "../common/cors";

const ORDERS_TABLE = process.env.ORDERS_TABLE!;

async function getOrderHandler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  try {
    const orderId = event.pathParameters?.id;
    if (!orderId) {
      return notFound("Order not found");
    }

    const callerId = event.requestContext.authorizer?.userId as string;

    const result = await dynamo.send(
      new GetCommand({ TableName: ORDERS_TABLE, Key: { orderId } })
    );

    if (!result.Item) {
      return notFound("Order not found");
    }

    // Solo el dueño de la orden puede verla
    if (result.Item.userId !== callerId) {
      return forbidden("You can only view your own orders");
    }

    return ok({ order: result.Item });
  } catch (err) {
    console.error("getOrder error:", err);
    return internalError();
  }
}

export const getOrder = withCors(getOrderHandler);
