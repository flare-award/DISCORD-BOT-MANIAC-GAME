"""Aura Bot launcher."""

from __future__ import annotations

import logging

from aurabot.bot import AuraBot
from aurabot.logging_setup import configure_logging
from config import load_settings


def main() -> None:
    settings = load_settings()
    configure_logging(settings.log_dir)
    logger = logging.getLogger("aurabot")

    bot = AuraBot(settings)
    try:
        bot.run(settings.token, log_handler=None)
    except KeyboardInterrupt:
        logger.info("Aura Bot stopped by keyboard interrupt")
    except Exception:
        logger.exception("Aura Bot terminated unexpectedly")
        raise


if __name__ == "__main__":
    main()
