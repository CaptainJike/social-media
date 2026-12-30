import json
from pathlib import Path

business_config = json.loads(Path(__file__).with_name("business_config.json").read_text(encoding="utf-8"))

# 业务常量
DOMAIN_TO_NAME = business_config["DOMAIN_TO_NAME"]
USER_AGENT_PC = business_config["USER_AGENT_PC"]
USER_AGENT_M = business_config["USER_AGENT_M"]
