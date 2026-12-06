require 'yaml'
require 'json'
require 'net/http'

# Only formatted wallet amounts leave this process.
begin
  home = ENV.fetch('DSH_HOME', File.join(Dir.home, '.dsh'))
  records = YAML.safe_load(File.read(File.join(home, '.credentials.yaml'))).fetch('records')
  grant = records.fetch('deepseek-account-platform/default')
  account = grant.fetch('payload')
  origin = 'https://platform.deepseek.com'
  exit 1 unless grant['kind'] == 'grant' && account['issuer'] == origin
  uri = URI('https://api.deepseek.com/user/balance')
  request = Net::HTTP::Get.new(uri)
  request['x-dsh-auth-token'] = account.fetch('token')
  response = Net::HTTP.start(uri.host, uri.port, use_ssl: true, open_timeout: 5, read_timeout: 7) { |http| http.request(request) }
  exit 1 unless response.is_a?(Net::HTTPSuccess)
  result = JSON.parse(response.body)
  amounts = result.fetch('balance_infos').map do |wallet|
    symbol = {'CNY' => '¥', 'USD' => '$'}.fetch(wallet.fetch('currency'))
    value = wallet.fetch('total_balance')
    raise ArgumentError unless value.is_a?(String) && /\A-?\d+(?:\.\d+)?\z/.match?(value)
    symbol + value
  end
  exit 1 if amounts.empty?
  puts JSON.generate(amounts)
rescue StandardError
  exit 1
end
