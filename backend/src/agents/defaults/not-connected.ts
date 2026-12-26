import { Injectable } from "@nestjs/common";
import { AgentNotConnectedError, type AdvocateAgent, type CheckerAgent, type DocumentReaderAgent } from "../contracts";

/** Заглушки до подключения агентов. Бросают понятную ошибку; оркестратор и обработчики превращают её в безопасный ответ. */
@Injectable()
export class NotConnectedChecker implements CheckerAgent {
  async check(): Promise<never> {
    throw new AgentNotConnectedError("checker");
  }
}
@Injectable()
export class NotConnectedReader implements DocumentReaderAgent {
  async read(): Promise<never> {
    throw new AgentNotConnectedError("reader");
  }
}
@Injectable()
export class NotConnectedAdvocate implements AdvocateAgent {
  async draft(): Promise<never> {
    throw new AgentNotConnectedError("advocate");
  }
}
