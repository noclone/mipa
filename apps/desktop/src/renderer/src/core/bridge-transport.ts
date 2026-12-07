import type { Transport } from '@mipa/client';
import type { CoreBridge } from '../../../shared/bridge';

type Delivery = { kind: 'message'; message: string } | { kind: 'closed'; reason: string | null };

export const connectBridge = async (bridge: CoreBridge): Promise<Transport> => {
  let connectionId: number | null = null;
  let deliver: ((delivery: Delivery) => void) | null = null;
  const early: Array<[number, Delivery]> = [];

  const receive = (id: number, delivery: Delivery): void => {
    if (connectionId === null || deliver === null) {
      early.push([id, delivery]);
    } else if (id === connectionId) {
      deliver(delivery);
    }
  };

  const unsubscribeMessage = bridge.onMessage((id, message) => receive(id, { kind: 'message', message }));
  const unsubscribeClosed = bridge.onClosed((id, reason) => receive(id, { kind: 'closed', reason }));
  const unsubscribe = (): void => {
    unsubscribeMessage();
    unsubscribeClosed();
  };

  try {
    connectionId = await bridge.connect();
  } catch (error) {
    unsubscribe();
    throw error;
  }
  const id = connectionId;

  return {
    send: (message) => bridge.send(id, message),
    close: () => {
      unsubscribe();
      bridge.disconnect(id);
    },
    start: (handlers) => {
      deliver = (delivery) => {
        if (delivery.kind === 'message') {
          handlers.message(delivery.message);
        } else {
          unsubscribe();
          handlers.closed(delivery.reason === null ? undefined : new Error(delivery.reason));
        }
      };
      for (const [earlyId, delivery] of early.splice(0)) {
        if (earlyId === id) {
          deliver(delivery);
        }
      }
    },
  };
};
