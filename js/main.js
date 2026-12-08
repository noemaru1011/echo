// ============================================================
// ソーシャルネットワーク上の意見形成シミュレーション（複数トピック版）
// - ノード = ユーザー、リンク = フォロー関係
// - 意見はトピックごとに -1.0（リベラル/赤）〜 +1.0（保守/青）の連続値
// - 毎ステップ「1人のユーザー」と「1つのトピック」をランダムに選び、
//   そのトピックについて「自分に近い意見の投稿」を読んで意見を更新する。
//   「遠い意見の相手」とは繋ぎ替え（アンフォロー→新規フォロー）を行う
// - 画面に表示できるのは1トピックぶんなので、#topic のセレクトボックスで
//   表示するトピックを切り替える（ノードの色と折れ線グラフが切り替わる）
//
// 必要なHTML:
//   <select id="topic"></select>
// ============================================================

// ---------- 描画領域のサイズ設定 ----------
// グラフ表示用divの幅・高さを取得（高さは速度調整UI(#speed-box)の分を差し引く）
var width = document.getElementById("demo-graph-layout").offsetWidth;
var height = document.getElementById("demo-graph-layout").offsetHeight - document.getElementById("speed-box").offsetHeight;

// ---------- 色スケール（意見値 → 色） ----------
var range_min = -1.0;  // 意見の最小値
var middle = 0;        // 意見の中間値
var range_max = 1.0;   // 意見の最大値
// -1: 赤 → 0: 紫 → +1: 青 の3色グラデーション
var colors = d3.scaleLinear().domain([range_min, middle, range_max]).range(["red", "purple", "blue"]);

// ---------- トピック設定 ----------
var all_topic_keys = ["TopicEconomy", "TopicEnvironment", "TopicForeign", "TopicEducation", "TopicHealth"];
var n_topics = Number($("#topic-count").val());   // トピック数
var topic_keys = all_topic_keys.slice(0, n_topics);
var view_topic = 0;
var cross_opinion_threshold = 20;
var below_threshold_t = null;

// ---------- シミュレーション制御用の変数 ----------
var count = 0;            // 経過ステップ数
var max_time = 2000;      // ログ・グラフに記録する最大ステップ数
var running = 0;          // 実行中フラグ（1: 実行中, 0: 停止中）
var slowest_time = 200;   // 最も遅い時の実行間隔(ms)
var remove_link = false;  // 前ステップで繋ぎ替えた「旧リンク」の削除待ちフラグ
// 実行間隔(ms)。スライダー値が大きいほど間隔が短い（速い）
var time_interval = slowest_time - Number($("#speed").val()),
  post = 0.4;           // 自分の意見を新規投稿する確率（残りは他者の投稿のリポスト）

// モデルのパラメータ（UIの入力値から取得）
var tolerance, learning, rewire;
get_parameters();
// シミュレーション全体で使う変数の宣言
var nodes, links, adj_list, simulation, svgLinks, svgNodes;

var n = 100, // ノード数
  m = 400; // リンク数

// 各ノードの意見の時系列データ（折れ線グラフ用）
// timeseries[トピック番号][ノード番号] の2次元構造
var timeseries = new Array(n_topics);
// flot（グラフライブラリ）の表示設定
var plotOptions = {
  xaxis: { min: 0 },
  yaxis: { min: range_min - 0.1, max: range_max + 0.1, tickLength: 0 },
  series: { lines: { lineWidth: 0.8 }, shadowSize: 0 },
  grid: {
    hoverable: false,
    borderWidth: 2,
    backgroundColor: '#fafafa'
  }
};
// 意見の推移を描く折れ線グラフを初期化（空データ）
var plot = $.plot($("#demo-epicurves"), [], plotOptions);

// ネットワーク図を描画するSVG要素を作成
var svg = d3.select("#demo-graph-layout").append("svg")
  .attr("width", width)
  .attr("height", height);

// ---------- トピック選択UIの初期化 ----------
// トピック名ごとに選択肢（option）を作成
topic_keys.forEach(function (key, t) {
  $("#topic").append($("<option>").val(t).text("$" + key));
});

// ---------- イベントハンドラの登録 ----------
$("#speed").on("change", update_speed);     // 速度スライダー
$("#soflow-t").on("change", update_para);   // 許容度(tolerance)
$("#soflow-i").on("change", update_para);   // 学習率(learning)
$("#soflow-u").on("change", update_para);   // 繋ぎ替え確率(rewire)
$("#topic").on("change", change_view_topic); // 表示トピックの切り替え
$("#topic-count").on("change", change_topic_count); // シミュレーション内のトピック数

reset_all();                       // ネットワークを初期化
$(document).ready(start_all);      // ページ読み込み完了で自動スタート

$("#start-button").click(start_all);
$("#stop-button").click(stop_all);
$("#reset-button").click(reset_all);
$("#default-button").click(default_para);

// 一定間隔でモデルを1ステップずつ実行
var interval = setInterval(run_Model, time_interval);

// ============================================================
// モデルの1ステップ分の処理
// ============================================================
function run_Model() {
  // 停止中なら何もしない
  if (running == 0) {
    return;
  }
  // 毎回ランダムに1ノードと1トピックを選び、そのノードのフォロー先を
  // 「そのトピックで意見が近い(concordant)」「遠い(discordant)」に分類する
  var t_node = nodes[getRandomInt(0, n - 1)],  // 今回の対象ノード
    topic = getRandomInt(0, n_topics - 1),   // 今回のトピック
    concordant_nodes = [],   // 意見が近いフォロー先
    discordant_nodes = [],   // 意見が遠いフォロー先
    other_nodes = [],        // まだ繋がっていない他ノード（繋ぎ替え先候補）
    discordant_links = [];   // 意見が遠い相手へのリンク
  // 前ステップで繋ぎ替えた際に残した旧リンク（表示用に一時保持）を削除
  if (remove_link == true) {
    links.splice(links.length - 1, 1);
    remove_link = false;
  }

  // 全リンクを走査し、対象ノードに関係するものを分類
  for (l in links) {
    var i = links[l].source,
      j = links[l].target;
    // 対象ノードがtarget側なら、source/targetを入れ替えて常にsourceが対象ノードになるようにする
    if (j.name == t_node.name) {
      var temp = i;
      i = j, j = temp, links[l].source = i, links[l].target = j;
    }
    if (i.name == t_node.name) {
      // 今回のトピックについて、自分の意見と相手の「投稿された意見」の差が許容範囲内なら concordant
      if (Math.abs(i.opinion[topic] - j.msg_opinion[topic]) <= tolerance) {
        concordant_nodes.push(j);
      } else {
        discordant_nodes.push(j);
        discordant_links.push(links[l]);
      }
    }
  }
  // 繋ぎ替え先の候補（自分以外で、まだ繋がっていないノード）を抽出
  for (l in nodes) {
    var n_t = nodes[l];
    if (n_t.name != t_node.name && discordant_nodes.indexOf(n_t) == -1 && concordant_nodes.indexOf(n_t) == -1) {
      other_nodes.push(n_t);
    }
  }
  var prev_opinion = t_node.opinion[topic];  // 更新前の意見（ログ表示用に保持）
  var chat_msg_one = chat_msg_two = chat_msg_three = "";  // チャットログ用メッセージ
  if (concordant_nodes.length > 0) {
    // 意見が近い投稿からは常に影響を受けて、今回のトピックの意見を更新する
    t_node.opinion[topic] = update_opinion(t_node, concordant_nodes, topic);
    // 新しい投稿の仕方は2通り
    if (Math.random() < post) {
      // (1) 更新後の自分の意見を投稿する
      t_node.msg_opinion[topic] = t_node.opinion[topic];
      chat_msg_three = transJS("PostMessage", { "t_node.name": t_node.name }) + "<br/>";
    } else {
      // (2) 意見が近いフォロー先の投稿からランダムに1つリポストする
      var repost_node = concordant_nodes[getRandomInt(0, concordant_nodes.length - 1)]
      t_node.msg_opinion[topic] = repost_node.msg_opinion[topic];
      chat_msg_three = transJS("RepostMessage", { "t_node.name": t_node.name, "repost_node.name": repost_node.name }) + "<br/>";
    }
    // 学習率が0より大きい（＝意見が変わりうる）場合、変化の方向をログに出力
    if (learning > 0) {
      chat_msg_one = transJS("ReadMessage", { "t_node.name": t_node.name, "concordant_nodes.length": concordant_nodes.length }) + "<br/>";
      if (prev_opinion <= 0) {
        // リベラル側（負）の人：さらに負になれば「よりリベラル」
        if (t_node.opinion[topic] < prev_opinion) {
          chat_msg_one += transJS("BecomeMoreProgressice", { "t_node.name": t_node.name }) + "<br/>";
        } else {
          chat_msg_one += transJS("BecomeLessProgressice", { "t_node.name": t_node.name }) + "<br/>";
        }
      }
      if (prev_opinion > 0) {
        // 保守側（正）の人：小さくなれば「保守度が低下」
        if (t_node.opinion[topic] < prev_opinion) {
          chat_msg_one += transJS("BecomeLessConservative", { "t_node.name": t_node.name }) + "<br/>";
        } else {
          chat_msg_one += transJS("BecomeMoreConservative", { "t_node.name": t_node.name }) + "<br/>";
        }
      }
    }
  } else { // 意見が近いフォロー先がいない場合は、自分の意見をそのまま投稿するだけ
    t_node.msg_opinion[topic] = t_node.opinion[topic];
    chat_msg_three = transJS("PostMessage", { "t_node.name": t_node.name }) + "<br/>";
  }
  // 意見が遠いフォロー先の1つを、まだ繋がっていないノードへ繋ぎ替える
  var t_link = false;
  if (discordant_nodes.length > 0) {
    if (Math.random() < rewire) {
      // 繋ぎ替え対象のリンクをランダムに選ぶ
      t_link = discordant_links[getRandomInt(0, discordant_links.length - 1)];
      // 旧リンクのコピーを末尾に追加（次ステップで削除。可視化で「切れたリンク」を見せるため）
      links.push(JSON.parse(JSON.stringify(t_link)));
      remove_link = true;
      // 繋ぎ替えに伴い、隣接リストとノードの次数(k)を更新
      var t_list = adj_list[t_node.index],        // 対象ノードの隣接リスト
        del_node = t_link.target,               // アンフォローされるノード
        del_node_list = adj_list[del_node.index],
        index_o = del_node_list.indexOf(t_node),
        index_d = t_list.indexOf(del_node),
        add_node = other_nodes[getRandomInt(0, other_nodes.length - 1)],  // 新たにフォローするノード
        add_node_list = adj_list[add_node.index];
      t_list.splice(index_d, 1);            // 旧フォロー先を削除
      del_node_list.splice(index_o, 1);
      t_list.push(add_node);                // 新フォロー先を追加
      add_node_list.push(t_node);
      del_node.k--;                         // 次数を更新
      t_link.target = add_node;             // リンクの接続先を付け替え
      add_node.k++;
      chat_msg_two = transJS("Unfollow", { "t_node.name": t_node.name, "del_node.name": del_node.name, "add_node.name": add_node.name }) + "<br/>";
    }
  }
  // ネットワーク図を再描画し、新しく繋がったリンクを強調表示
  update_network(t_node, t_link);
  update_cross_opinion_ratio(count + 1);
  // 隣接ノードとの意見の平均的なズレ（全トピック）を計算し、斥力の強さに反映
  avg_deviation = cal_avg_deviation();
  update_strength(avg_deviation);
  // 記録上限までは、グラフとチャットログを更新
  if (count < max_time) {
    update_plot(count);
    // どのトピックの話かをログの先頭に表示
    var topic_label = "【" + transJS(topic_keys[topic]) + "】";
    $("#demo-chatting").append(topic_label + "<br/>" + chat_msg_one + chat_msg_two + chat_msg_three + "<br/>");
  }
  showChatting();
  count += 1;
}

// チャット欄のスクロール位置を制御
function showChatting() {
  // 追加前に、すでに一番下までスクロールされているか判定
  var chatting = document.getElementById('demo-chatting');
  var shouldScroll = chatting.scrollTop + chatting.clientHeight === chatting.scrollHeight;
  // 一番下にいない場合に最下部へスクロール
  if (!shouldScroll) {
    chatting.scrollTop = chatting.scrollHeight;
  }
}

// 対象ノードの、指定トピックにおける新しい意見を計算
// 新意見 = (1-学習率) × 自分の意見 + 学習率 × 意見の近い相手の投稿意見の平均
function update_opinion(t_node, concordant_nodes, topic) {
  var sum = 0;
  for (k in concordant_nodes) {
    sum += concordant_nodes[k].msg_opinion[topic];
  }
  var opinion_f = (1 - learning) * t_node.opinion[topic] + learning * sum / concordant_nodes.length;
  return opinion_f;
}

// ネットワーク全体の「隣接ノードとの意見差」の平均を計算
// 全トピックの差を合算して二乗平均平方根を各ノードで求め、それを平均する
function cal_avg_deviation() {
  var total = 0,
    len = 0;
  for (i in adj_list) {
    var nlist = adj_list[i],
      squ = 0;
    if (nlist.length > 0) {
      for (j in nlist) {
        for (var t = 0; t < n_topics; t++) {
          squ += Math.pow((nlist[j].opinion[t] - nodes[i].opinion[t]), 2);
        }
      }
      total += Math.sqrt(squ / (nlist.length * n_topics));
      len += 1;
    }
  }
  return total / len;
}

// 表示トピックの切り替え：ノードの色とグラフを表示トピックのものに描き直す
function change_view_topic() {
  view_topic = Number($("#topic").val());
  update_network();
  plot.setData(timeseries[view_topic]);
  plot.setupGrid();
  plot.draw();
  update_cross_opinion_ratio();
}

// 表示中トピックについて、許容範囲を超える意見差のリンク割合を表示
function update_cross_opinion_ratio(step) {
  var different_links = 0;
  var link_count = links.length - (remove_link ? 1 : 0);
  for (var l = 0; l < link_count; l++) {
    var link = links[l];
    if (Math.abs(link.source.opinion[view_topic] - link.target.opinion[view_topic]) > tolerance) {
      different_links++;
    }
  }
  var ratio = link_count > 0 ? (different_links / link_count) * 100 : 0;
  $("#cross-opinion-ratio").text(ratio.toFixed(1) + "%");
  if (ratio < cross_opinion_threshold) {
    if (below_threshold_t === null) {
      below_threshold_t = step === undefined ? count : step;
    }
  } else {
    below_threshold_t = null;
  }
  $("#cross-opinion-time").text(below_threshold_t === null ? "" : below_threshold_t);
}

// トピック数の変更時：対象トピックを更新してシミュレーションを初期化
function change_topic_count() {
  var wasRunning = running === 1;
  n_topics = Number($(this).val());
  topic_keys = all_topic_keys.slice(0, n_topics);
  view_topic = 0;
  timeseries = new Array(n_topics);
  $("#topic").empty();
  topic_keys.forEach(function (key, t) {
    $("#topic").append($("<option>").val(t).text(transJS(key)));
  });
  reset_all();
  if (wasRunning) {
    start_all();
  }
}

// ネットワーク図（リンクとノード）を描き直す
// t_node: 今回選ばれたノード（黒で強調） / t_link: 繋ぎ替えたリンク（太線で強調）
function update_network(t_node, t_link) {
  // safari はパラメータのデフォルト値指定に対応していないため手動で設定
  if (t_node === undefined) {
    t_node = false;
  }
  if (t_link === undefined) {
    t_link = false;
  }
  // 既存の描画をいったん全消去
  svg.selectAll("line.link, circle.node").remove();
  // SVGにはHTMLのz-indexに相当するものがなく、要素の記述順で重なりが決まる。
  // そのため、リンクの後にノードを追加してノードが手前に表示されるようにする。

  // リンクを線として描画
  svgLinks = svg.selectAll("line.link").data(links, function (d) { return d.index; })
    .enter().append("line")
    .attr("class", "link");

  // ノードを円として描画（半径は次数kに比例、色は表示中トピックの意見値に対応）
  svgNodes = svg.selectAll("circle.node").data(nodes, function (d) { return d.index; })
    .enter().append("circle")
    .attr("class", "node")
    .attr("r", function (d) { return 2 * Math.sqrt(d.k); })
    .style("fill", function (d) { return colors(d.opinion[view_topic]); })
    .call(d3.drag()                       // ドラッグ操作を有効化
      .on("start", dragstarted)
      .on("drag", dragged)
      .on("end", dragended));

  // 今回選ばれたノードを黒で強調
  if (t_node != false) {
    svgNodes._groups[0][t_node.index].style.fill = "black";
  }
  if (t_link != false) {
    // 削除された旧リンク（破線）と新しいリンクを強調表示
    svgLinks._groups[0][links.length - 1].style.strokeDasharray = "5, 5";
    svgLinks._groups[0][links.length - 1].style.strokeOpacity = 1;
    svgLinks._groups[0][links.length - 1].style.strokeWidth = 2;
    svgLinks._groups[0][t_link.index].style.strokeOpacity = 1;
    svgLinks._groups[0][t_link.index].style.strokeWidth = 2;
  }
  // 力学シミュレーションを少し再加熱して再開（レイアウトを再調整）
  simulation.alpha(0.1);
  simulation.restart();
}

// 意見の時系列グラフを更新
// 全トピックのデータを記録し、グラフには表示中トピックだけを描画する
function update_plot(count) {
  for (var t = 0; t < n_topics; t++) {
    for (var i = 0; i < n; i++) {
      // 各ノードの現在の意見を (ステップ数, 意見値) として追加
      timeseries[t][nodes[i].name].data.push([count, nodes[i].opinion[t]]);
    }
  }
  plot.setData(timeseries[view_topic]);
  plot.setupGrid();
  plot.draw();
}

// ---------- ノードのドラッグ操作 ----------
function dragstarted(d) {
  // ドラッグ開始時にシミュレーションを再加熱し、ノードの位置を固定
  if (!d3.event.active) simulation.alphaTarget(0.2).restart();
  d.fx = d.x;
  d.fy = d.y;
}

function dragged(d) {
  // ドラッグ中はマウス位置にノードを固定
  d.fx = d3.event.x;
  d.fy = d3.event.y;
}

function dragended(d) {
  // ドラッグ終了時にシミュレーションを落ち着かせ、固定を解除
  if (!d3.event.active) simulation.alphaTarget(0);
  d.fx = null;
  d.fy = null;
}

// シミュレーションの各tickで呼ばれ、ノードとリンクの座標を更新
function ticked() {
  svgNodes
    .attr("cx", function (d) {
      // ノードが描画領域（横方向）からはみ出さないよう補正
      var radius = 2 * Math.sqrt(d.k);
      var max = width - radius;
      if (d.x < radius) {
        return d.x = radius + 1;
      } else if (d.x > max) {
        return d.x = max - 1;
      } else {
        return d.x = d.x;
      }
    })
    .attr("cy", function (d) {
      // 縦方向も同様に補正
      var radius = 2 * Math.sqrt(d.k);
      var max = height - radius;
      if (d.y < radius) {
        return d.y = radius + 1;
      } else if (d.y > max) {
        return d.y = max - 1;
      } else {
        return d.y = d.y;
      }
    });
  // リンクの両端をそれぞれのノード位置に合わせる
  svgLinks
    .attr("x1", function (d) { return d.source.x; })
    .attr("y1", function (d) { return d.source.y; })
    .attr("x2", function (d) { return d.target.x; })
    .attr("y2", function (d) { return d.target.y; });
}

// ---------- パラメータ・UI操作関連 ----------

// 速度スライダー変更時：実行間隔を更新してタイマーを張り直す
function update_speed() {
  p = Number($(this).val());
  clearInterval(interval);
  time_interval = slowest_time - p;
  interval = setInterval(run_Model, time_interval);
}

// UIからモデルのパラメータを読み込む
function get_parameters() {
  tolerance = Number($("#soflow-t").val());  // 許容度
  learning = Number($("#soflow-i").val());   // 学習率
  rewire = Number($("#soflow-u").val());     // 繋ぎ替え確率
}

// パラメータ変更時：変更されたセレクトボックスのidに応じて対応する変数を更新
function update_para() {
  p = Number($(this).val());
  name = $(this).attr("id");
  if (name == "soflow-t") {
    tolerance = p;
  } else if (name == "soflow-i") {
    learning = p;
  } else {
    rewire = p;
  }
  update_cross_opinion_ratio();
}

// パラメータをデフォルト値に戻す
function default_para() {
  $("#soflow-t").val(0.4);
  tolerance = 0.4;
  $("#soflow-i").val(0.8);
  learning = 0.8;
  $("#soflow-u").val(0.9);
  rewire = 0.9;
  update_cross_opinion_ratio();
}

// シミュレーション開始
function start_all() {
  running = 1;
}

// シミュレーション停止
function stop_all() {
  running = 0;
}

// シミュレーションを初期状態にリセット
function reset_all() {
  stop_all();
  count = 0;
  below_threshold_t = null;
  remove_link = false;
  $("#demo-chatting").html("");
  showChatting();
  // n個のノードとm本のリンクを持つランダムネットワークを生成
  [nodes, links, adj_list] = createRandomNet(n, m);
  // トピックごと・ノードごとに時系列データを初期化し、
  // グラフの線の色を初期意見の色に設定
  for (var t = 0; t < n_topics; t++) {
    timeseries[t] = [];
    for (var i = 0; i < n; i++) {
      timeseries[t][i] = [];
      timeseries[t][i].data = [];
      timeseries[t][i].color = colors(nodes[i].opinion[t]);
    }
  }

  // d3の力学シミュレーションを設定
  simulation = d3.forceSimulation()
    .force("link", d3.forceLink().id(function (d) { return d.index; }).distance(10).strength(0.1))  // リンクで引き合う力
    .force("charge", d3.forceManyBody().strength(-73))                                              // ノード同士の斥力
    .force("center", d3.forceCenter(width / 2, height / 2));                                        // 中心へ引き寄せる力

  simulation
    .nodes(nodes)
    .on("tick", ticked);

  simulation.force("link")
    .links(links);

  update_network();
  update_cross_opinion_ratio();
  update_plot(count);
}

// 意見のズレが大きいほど斥力を強め、ノード間が離れるようにする
function update_strength(avg_deviation) {
  simulation.force("charge", d3.forceManyBody().strength(-1 - avg_deviation * 90));
}

// ---------- ネットワーク生成・ユーティリティ ----------

// n個のノード、m本のリンクを持つランダムグラフを生成
// 戻り値: [ノード配列, リンク配列, 隣接リスト]
function createRandomNet(n, m) {
  var nodes = d3.range(n).map(function (i) { return { name: i }; }),
    list = randomChoose(unorderedPairs(d3.range(n)), m),  // 全ペアからm組をランダムに選ぶ
    links = list.map(function (a) { return { source: a[0], target: a[1] }; });
  var adj_list = [];
  // 各ノードの次数・意見・隣接リストを初期化
  for (n in nodes) {
    nodes[n].k = 0;
    nodes[n].opinion = [];       // トピックごとの内心の意見
    nodes[n].msg_opinion = [];   // トピックごとの投稿している意見
    for (var t = 0; t < n_topics; t++) {
      var num = genRandomValue(range_min, range_max);  // 初期意見はトピックごとにランダム
      nodes[n].opinion.push(num);
      nodes[n].msg_opinion.push(num);                  // 最初は内心と同じ意見を投稿
    }
    adj_list[n] = [];
  }
  // リンクをもとに次数と隣接リストを構築
  for (l in links) {
    nodes[links[l].source].k++;
    nodes[links[l].target].k++;
    var i = links[l].source;
    var j = links[l].target;
    adj_list[i].push(nodes[j]);
    adj_list[j].push(nodes[i]);
  }
  return [nodes, links, adj_list];
}

/**
 * min（含む）以上 max（含まない）未満のランダムな実数を返す
 */
function genRandomValue(min, max) {
  return Math.random() * (max - min) + min;
}

/**
 * min（含む）以上 max（含む）以下のランダムな整数を返す
 * （Math.round() を使うと分布が一様にならないので Math.floor を使用）
 */
function getRandomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// 配列sから重複なしでk個の要素をランダムに選んで返す（sは破壊的に変更される）
function randomChoose(s, k) {
  var a = [], i = -1, j;
  while (++i < k) {
    j = Math.floor(Math.random() * s.length);
    a.push(s.splice(j, 1)[0]);
  };
  return a;
}

// 配列sの全要素から作れる順不同のペア（組み合わせ）を全て返す
function unorderedPairs(s) {
  var i = -1, a = [], j;
  while (++i < s.length) {
    j = i;
    while (++j < s.length) a.push([s[i], s[j]])
  };
  return a;
}

// 小数第2位に丸める
function roundToTwo(num) {
  return +(Math.round(num + "e+2") + "e-2");
}

// ---------- 説明（Info）パネルの開閉 ----------
// パネルを右へスライドして閉じ、ナビゲーションを再表示
function closeInfoArea() {
  $("#info")
    .css("right", "0px")
    .animate({ "right": "-100%" }, 800)
  $("nav").show()
}

// パネルを右からスライドして表示し、ナビゲーションを隠す
function showInfoArea() {
  $("#info")
    .css("right", "-100%")
    .animate({ "right": "0px" }, 800)
  $("nav").hide()
}

$("#info-tab").on("click", showInfoArea);
$("#info-close").on("click", closeInfoArea);
